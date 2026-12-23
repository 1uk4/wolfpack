import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { isInjectedUserText } from "../notices/injected-text.js";
import { roundNotes, type RoundSlot } from "./max-turns.js";

export const DROPPED_CALL_MESSAGE = "The model's tool call was lost (bridge dropped it); please resend";
export const EMPTY_ACK_MESSAGE = 'The model answered with an empty acknowledgement ("No response requested") twice; please resend';
/**
 * Sent after every tool-result round, replacing the bridge default "[Continue from the tool result above.]"
 * (pi-claude-bridge-stateless src/stateless/plan.ts:11), which the model read as "nothing asked of me" after
 * acknowledgement-only results (launched, resumed, saved) and answered "No response requested." Passed to the bridge as
 * its `continuePrompt` option;.
 */
export const CONTINUE_PROMPT =
  "If more work remains, call the next tool; otherwise send your closing message: what you did and what is pending (see Ending a turn). Never reply 'No response requested' or an empty acknowledgement.";
/** Appended inside the last message of an empty-ack retry. Differs from CONTINUE_PROMPT on purpose: the model already ignored that one. */
export const EMPTY_ACK_NUDGE =
  "Your previous reply was empty. Send your closing message to the owner now: what you did, what you found, what is pending (see Ending a turn), or call the next tool.";
/** Visible text of a turn the model ended with only the ack phrase after an owner message (nothing was asked of it to answer). */
export const NEUTRAL_LINE = "(Nothing further to add.)";
export const NO_TERMINAL_MESSAGE = "The model stream ended without a result";

/**
 * Net for a call the bridge dropped (work-wolfpack-7g4ZFMJ). withMaxTurnsAsTurnEnd records a summary in the round slot
 * whenever it rewrites error_max_turns; every ordinary tool round does too. A DROP is a rewritten round whose final pi
 * message has stopReason stop, no toolCall and no visible text. A round without a rewrite is never touched (a legitimate
 * empty end of turn stays as it is). A rewritten round with real text plus a dropped call is NOT a drop here: the user
 * has the text, the turn ends normally, and it is not retried.
 *
 * Why here (the provider stream) and not wolfd's thread.ts: only here do we know the rewrite happened (the slot), a retry
 * is a clean second bridge round before pi has seen anything, and subagents and every other caller of the provider get
 * the net too. thread.ts sees only the finished message and could not tell a drop from a real empty answer.
 *
 * What is held and what streams: `start` and `thinking_*` events stream live (thinking must not arrive in one burst after
 * it finishes). Everything else (text_*, toolcall_*) is held until the round shows visible text or a tool call, then
 * released and streamed live. A drop has neither, so only held events would have to be taken back.
 *
 * Retry: once, on a drop, only while nothing but `start` was emitted. A retry cannot continue cleanly after thinking was
 * shown: the bridge numbers content blocks from 0 per round and pi builds one message from the stream's partials, so the
 * retry's thinking would duplicate what the user saw and its indices would collide with the first round's. So when
 * thinking was already emitted, a drop ends the stream with the visible DROPPED_CALL_MESSAGE error, no retry. The retry's
 * own `start` is skipped (the consumer already has one). A second drop ends with the same error. An aborted signal is never
 * retried: the stream ends with the aborted error. A stream that ends with neither done nor error gets an error event (no
 * retry: the outcome is unknown and a retry is paid for). The dropped attempt's usage is added to the final message.
 *
 * Empty ack: the model sometimes ends a turn with only "No response requested." (stopReason stop or length, no toolCall;
 * the LAST text block is the phrase). Text blocks that are still a prefix of the phrase are held per block until they turn
 * into something else, so the phrase never reaches the user, even after real text. Outcomes:
 * - the last context message is a toolResult or wolfd-injected user text (the model must answer): one retry with
 *   EMPTY_ACK_NUDGE, then, or when no retry is possible (thinking shown), an error event with EMPTY_ACK_MESSAGE;
 * - an owner message ("ok", "thanks"): a normal done whose only text is NEUTRAL_LINE, never an error;
 * - the ack after real text in the same message: a normal done, the ack block dropped, the real text kept.
 * Ack-only text blocks are removed from the final message wherever they sit.
 * Provider coverage: the Max-subscription provider (claude-stateless) is the one wrapped; the direct anthropic provider
 * (also registered in providers/index.ts) does not produce the ack.
 */
const ACK = "no response requested.";
const ACK_RE = /^\s*no response requested\.?\s*$/i;
const isAckBlock = (b: any) => b?.type === "text" && ACK_RE.test(String(b.text ?? ""));
const isEmptyAck = (msg: any) => {
  const c = msg?.content ?? [];
  const texts = c.filter((b: any) => b?.type === "text");
  return (
    (msg?.stopReason === "stop" || msg?.stopReason === "length") &&
    !c.some((b: any) => b?.type === "toolCall") &&
    texts.length > 0 &&
    ACK_RE.test(String(texts.at(-1).text ?? ""))
  );
};
/**
 * User messages wolfd injects itself (ask result, skip, answer, superseded note, task notice, sub-agent delivery or merge).
 * The model must answer these, so a bare ack to one is a failure like an ack to a tool result. A genuine owner chat
 * message is none of these and is never retried (a real "ok" may deserve a short ack: it ends with NEUTRAL_LINE).
 */
const userText = (m: any): string =>
  typeof m?.content === "string"
    ? m.content
    : Array.isArray(m?.content)
      ? m.content.map((b: any) => (b?.type === "text" ? String(b.text ?? "") : "")).join("")
      : "";
const needsAnswer = (last: any) => last?.role === "toolResult" || (last?.role === "user" && isInjectedUserText(userText(last)));
const stillAckPrefix = (text: string) => ACK.startsWith(text.trim().toLowerCase());
const isDropped = (slot: RoundSlot, msg: any) =>
  slot.rewrite !== undefined &&
  msg?.stopReason === "stop" &&
  !(msg.content ?? []).some((b: any) => b?.type === "toolCall" || (b?.type === "text" && String(b.text ?? "").trim() !== ""));

const NUM = ["input", "output", "cacheRead", "cacheWrite", "totalTokens"] as const;
const COST = ["input", "output", "cacheRead", "cacheWrite", "total"] as const;
const addUsage = (msg: any, extra: any) => {
  if (!extra || !msg?.usage) return msg;
  const u = msg.usage;
  const sum: any = { ...u, cost: { ...(u.cost ?? {}) } };
  for (const k of NUM) sum[k] = (u[k] ?? 0) + (extra[k] ?? 0);
  for (const k of COST) sum.cost[k] = (u.cost?.[k] ?? 0) + (extra.cost?.[k] ?? 0);
  return { ...msg, usage: sum };
};

export const withDroppedCallNet =
  (stream: (...a: any[]) => any, log: (line: string) => void = (l) => console.warn(l), forget?: (sessionId: string) => unknown) =>
  (model: any, context: any, options?: any) => {
    const out = createAssistantMessageEventStream();
    const pid: string = model?.provider ?? "claude-stateless"; // log prefix: the wrapped provider (plug-ins reach this through ctx.kit)
    void (async () => {
      let carried: any; // usage of dropped attempts
      let lastMsg: any;
      let started = false;
      let thinkingShown = false;
      let ctx = context; // an empty-ack retry runs on a copy whose last message carries EMPTY_ACK_NUDGE
      for (let attempt = 1; attempt <= 2; attempt++) {
        const slot: RoundSlot = {};
        const inner = roundNotes.run(slot, () => stream(model, ctx, options));
        let held: any[] | undefined = [];
        let committed = false; // visible text or a tool call was released
        const release = () => {
          const h = held;
          held = undefined;
          h?.forEach((e) => out.push(e));
        };
        let retry = false;
        const ackCtx = needsAnswer((context?.messages ?? []).at(-1));
        // The nudge rides inside the last message (tool result or injected user text), never as a standalone owner-like user turn.
        const retryCtx = () => {
          const msgs = [...(context?.messages ?? [])];
          const last = msgs.at(-1);
          const c = last?.content;
          msgs[msgs.length - 1] = {
            ...last,
            content: typeof c === "string" ? `${c}\n\n${EMPTY_ACK_NUDGE}` : [...(Array.isArray(c) ? c : []), { type: "text", text: EMPTY_ACK_NUDGE }],
          };
          return { ...context, messages: msgs };
        };
        let textAcc = "";
        let textOpen = false; // a text block is open (text_start seen, text_end not yet); a delta with none open starts one implicitly
        let blk: any[] | undefined; // events of the open text block while it could still be the bare ack phrase
        const pass = (e: any) => {
          if (held) held.push(e);
          else out.push(e);
        };
        const flushBlock = () => {
          const b = blk;
          blk = undefined;
          b?.forEach(pass);
          if (textAcc.trim() !== "") {
            committed = true;
            release();
          }
        };
        for await (const e of inner as AsyncIterable<any>) {
          if (e.type === "done") {
            const isAck = isEmptyAck(e.message);
            const ack = ackCtx && !committed && isAck;
            if (!committed && (ack || isDropped(slot, e.message))) {
              log(ack ? `${pid}: EMPTY ACK (attempt ${attempt})` : `claude-stateless: DROPPED TOOL CALL (attempt ${attempt}): ${slot.rewrite}`);
              lastMsg = e.message;
              // Claude Code itself writes the ack into the resumed session file as a <synthetic> record (and the bridge's verify
              // skips such records), so the next round would replay it. Drop the file; the next round rebuilds it from pi's transcript.
              if (ack && forget && options?.sessionId) {
                try {
                  await forget(options.sessionId);
                } catch (err) {
                  log(`${pid}: could not drop the session after an empty ack: ${err instanceof Error ? err.message : String(err)}`);
                }
              }
              if (options?.signal?.aborted) {
                out.push({
                  type: "error",
                  reason: "aborted",
                  error: { ...addUsage(e.message, carried), content: [], stopReason: "aborted", errorMessage: "aborted" },
                });
                out.end();
                return;
              }
              if (attempt === 1 && !thinkingShown) {
                carried = addUsage({ usage: carried ?? zeroUsage() }, e.message.usage).usage;
                retry = true;
                if (ack) ctx = retryCtx();
                break;
              }
              out.push({
                type: "error",
                reason: "error",
                error: { ...addUsage(e.message, carried), content: [], stopReason: "error", errorMessage: ack ? EMPTY_ACK_MESSAGE : DROPPED_CALL_MESSAGE },
              });
              out.end();
              return;
            }
            let message = e.message;
            if ((message?.content ?? []).some(isAckBlock)) {
              // No retry: the ack block never reaches the owner. Keep the real content; an ack-only turn ends with the neutral line.
              const content = message.content.filter((b: any) => !isAckBlock(b));
              const real = content.some((b: any) => b?.type === "text" || b?.type === "toolCall");
              release();
              if (!real) {
                // Past every block already streamed (the unfiltered content), so the index never collides with e.g. a thinking block.
                const i = message.content.length;
                content.push({ type: "text", text: NEUTRAL_LINE });
                const partial = { ...message, content: [...message.content, { type: "text", text: NEUTRAL_LINE }] };
                out.push({ type: "text_start", contentIndex: i, partial } as never);
                out.push({ type: "text_delta", contentIndex: i, delta: NEUTRAL_LINE, partial } as never);
                out.push({ type: "text_end", contentIndex: i, content: NEUTRAL_LINE, partial } as never);
              }
              message = { ...message, content };
            }
            if (message?.stopReason === "stop" && !(message.content ?? []).some((b: any) => b?.type === "toolCall")) {
              // Length only: no reply text in the log.
              log(
                `${pid}: END TURN text length=${
                  (message.content ?? [])
                    .filter((b: any) => b?.type === "text")
                    .map((b: any) => String(b.text ?? ""))
                    .join("").length
                }`,
              );
            }
            release();
            out.push({ ...e, message: addUsage(message, carried) });
            out.end();
            return;
          }
          if (e.type === "error") {
            release();
            out.push(e);
            out.end();
            return;
          }
          if (e.type === "start") {
            if (!started) {
              started = true;
              out.push(e);
            }
            continue;
          }
          if (e.type.startsWith("thinking_")) {
            release();
            thinkingShown = true;
            out.push(e);
            continue;
          }
          if (e.type === "text_start") {
            textAcc = "";
            textOpen = true;
            blk = [e];
            continue;
          }
          if (e.type === "text_delta") {
            if (!textOpen) {
              textOpen = true;
              textAcc = "";
              blk = [];
            } // bridge sent a delta without text_start (work-wolfpack-OL5hocm)
            textAcc += String(e.delta ?? "");
            if (!blk) {
              pass(e);
              continue;
            }
            blk.push(e);
            if (textAcc.trim() !== "" && !stillAckPrefix(textAcc)) flushBlock();
            continue;
          }
          if (e.type === "text_end") {
            textOpen = false;
            if (!blk) {
              pass(e);
              continue;
            }
            if (ACK_RE.test(textAcc)) {
              blk = undefined;
              continue;
            } // the bare ack block is dropped from the stream
            blk.push(e);
            flushBlock();
            continue;
          }
          pass(e);
          if (e.type === "toolcall_start") {
            committed = true;
            release();
          }
        }
        if (!retry) break; // the inner stream ended without done or error
      }
      out.push({
        type: "error",
        reason: "error",
        error: {
          ...addUsage(lastMsg ?? { role: "assistant", usage: zeroUsage() }, undefined),
          content: [],
          stopReason: "error",
          errorMessage: NO_TERMINAL_MESSAGE,
        },
      });
      out.end();
    })().catch((err) => {
      out.push({
        type: "error",
        reason: "error",
        error: { role: "assistant", content: [], stopReason: "error", errorMessage: String(err?.message ?? err) },
      } as never);
      out.end();
    });
    return out;
  };

function zeroUsage() {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
}

/**
 * ThreadMessage reconstruction from engine entries.
 *
 * Fidelity limits (text + capped tool calls; no thinking):
 * - Only `pi.user` and `pi.assistant` entries become messages; system and bookkeeping entries are dropped.
 * - Text is the concatenation of text blocks; thinking is dropped. Tool calls ride `tools` (capped args/result, paired
 *   with their `pi.tool_result` entry by callId, `textOffset` = text length at the call). An assistant entry with no
 *   text and no tool calls yields no message; a pure tool round yields one with `text: ""`.
 * - Consecutive assistant messages (the rounds of one turn, split by tool calls) are merged into ONE message, text
 *   joined by a blank line, so the thread shows one assistant message per turn; a steer's user message splits them.
 * - Ids are `entry-<engine entry id>` (of the first merged entry; a turn that starts with a tool-only round uses that
 *   entry's id, since such rounds now yield a message) (NOT the submit ack's messageId, which is the engine submission id).
 * - Object tool calls (`show_decision`) become `objects` on the assistant message of their first call: one entry per
 *   objectId, holding the latest rev's data. Objects are created when the call's RESULT lands, and only for a
 *   successful one (rev = successful completed calls with that id: the same rule as the live events). The full
 *   (uncapped) args are kept aside for it, since the call's own `args` are capped.
 * - A `pi.reset` entry (fresh start) is the same row with reason "fresh-start" and the page as summary.
 * - A `pi.compaction` entry becomes its own assistant-role row with empty text and `compaction: {summary, reason}`.
 * - `at` is the message's own timestamp (ms epoch) when present, else the time we first saw the entry.
 */
import { visibleFields, type ThreadMessage, type ThreadObject } from "@wolfpack/protocol";
import {
  CARD_ANSWER_KIND,
  USER_ENTRY_KIND,
  cardOfToolMessage,
  objectFromCall,
  pinFromCall,
  type CardAnswerData,
  type EngineEvent,
} from "@wolfpack/engine/turn";
import { answerValue, survivesMessage } from "../cards/cards.js";
import { stripSkillBlock } from "@wolfpack/engine/notices/skill-block.js";
import { blocksOf, markCut, settleCut } from "./transcript/cut-reply.js";
import { stripOpenNotes, stripSupersededNotes, stripTaskNotice, type SupersededCard } from "@wolfpack/engine/notices/superseded-note.js";

type Entry = Extract<EngineEvent, { type: "message_end" }>["entry"];

const COMPACTION_KIND = "pi.compaction";
const RESET_KIND = "pi.reset";
/** Entries shown as a divider row in the chat: a compaction, or a reset (fresh start). */
export const isDividerKind = (kind: string | undefined): boolean => kind === COMPACTION_KIND || kind === RESET_KIND;
const SUMMARY_OPEN = "<summary>\n";
const SUMMARY_CLOSE = "\n</summary>";

function entryText(entry: Entry): string {
  const msg = entry.model?.[0] as { content?: unknown } | undefined;
  return typeof msg?.content === "string"
    ? msg.content
    : Array.isArray(msg?.content)
      ? (msg!.content as Array<{ type: string; text?: string }>)
          .filter((b) => b.type === "text")
          .map((b) => b.text ?? "")
          .join("")
      : "";
}

/** The summary text of a compaction entry, pi-durable's wrapper (prefix + <summary> tags) removed. */
function compactionSummary(entry: Entry): string {
  const raw = entryText(entry);
  const a = raw.indexOf(SUMMARY_OPEN);
  if (a < 0) return raw.trim();
  const body = raw.slice(a + SUMMARY_OPEN.length);
  return (body.endsWith(SUMMARY_CLOSE) ? body.slice(0, -SUMMARY_CLOSE.length) : body).trim();
}

const SKIPPED_RESULT = "(skipped by the user)";

export function messageFromEntry(entry: Entry, now: () => Date = () => new Date()): ThreadMessage | undefined {
  if (entry.kind !== USER_ENTRY_KIND && entry.kind !== "pi.assistant") return undefined;
  const msg = entry.model?.[0] as { role?: string; content?: unknown; timestamp?: number } | undefined;
  if (!msg) return undefined;
  const role = entry.kind === USER_ENTRY_KIND ? "user" : "assistant";
  let text = "";
  if (typeof msg.content === "string") text = msg.content;
  else if (Array.isArray(msg.content)) {
    text = (msg.content as Array<{ type: string; text?: string }>)
      .filter((b) => b.type === "text")
      .map((b) => b.text ?? "")
      .join("");
  }
  if (role === "assistant" && text === "") return undefined;
  const at = typeof msg.timestamp === "number" ? new Date(msg.timestamp) : now();
  return { id: `entry-${entry.id}`, role, text, at: at.toISOString() };
}

/** The newest user or assistant timestamp in `entries`, or `since` when that is later. ISO strings from toISOString, so they compare as text. */
export function newestActivity(entries: readonly Entry[], since?: string): string | undefined {
  let newest = since;
  for (const e of entries) {
    const at = entryTime(e);
    if (at && (!newest || at > newest)) newest = at;
  }
  return newest;
}

function entryTime(e: Entry): string | undefined {
  const t = (e.model?.[0] as { timestamp?: number } | undefined)?.timestamp;
  return (e.kind === USER_ENTRY_KIND || e.kind === "pi.assistant") && typeof t === "number" ? new Date(t).toISOString() : undefined;
}

const TOOL_CAP = 4096;
const ARG_STRING_CAP = 1024;

/** Cut at `n` UTF-16 units without splitting a surrogate pair. */
export function sliceSafe(s: string, n: number): string {
  if (s.length <= n) return s;
  let end = n;
  const c = s.charCodeAt(end - 1);
  if (c >= 0xd800 && c <= 0xdbff) end--;
  return s.slice(0, end);
}

/**
 * Cap tool args but keep them an OBJECT: every string value (nested included) is cut to ARG_STRING_CAP; if the JSON
 * is still over TOOL_CAP, the largest string values are shortened first until it fits. Any cut sets `_truncated: true`
 * at the top level. Always terminates: it stops when a cut no longer shortens the string, when the longest string is
 * 17 or fewer (a cut to 16 + "…" no longer shrinks it), or at a hard iteration cap. In those cases the best-effort
 * object is returned even though it may still be over TOOL_CAP.
 */
function capArgs(args: unknown): unknown {
  let cut = false;
  const cap = (v: unknown): unknown => {
    if (typeof v === "string") {
      if (v.length <= ARG_STRING_CAP) return v;
      cut = true;
      return `${sliceSafe(v, ARG_STRING_CAP)}…`;
    }
    if (Array.isArray(v)) return v.map(cap);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cap(x)]));
    return v;
  };
  const capped = cap(args);
  if (!capped || typeof capped !== "object" || Array.isArray(capped)) return capped;
  const obj = capped as Record<string, unknown>;
  let total = (JSON.stringify(obj) ?? "").length;
  // Shorten the largest string values (top-level and nested) until the total fits.
  const strings: Array<{ holder: Record<string, unknown> | unknown[]; key: string | number }> = [];
  const collect = (h: Record<string, unknown> | unknown[]) => {
    for (const [k, x] of Object.entries(h)) {
      if (typeof x === "string") strings.push({ holder: h, key: Array.isArray(h) ? Number(k) : k });
      else if (x && typeof x === "object") collect(x as Record<string, unknown>);
    }
  };
  collect(obj);
  const get = (r: (typeof strings)[number]) => (r.holder as never)[r.key] as string;
  // Backstop: each cut at least halves a string or ends the loop, so this is never reached in practice.
  const maxPasses = strings.length * 64 + 64;
  for (let pass = 0; total > TOOL_CAP && pass < maxPasses; pass++) {
    const big = strings.reduce((m, r) => (get(r).length > get(m).length ? r : m), strings[0]!);
    if (!big) break;
    const old = get(big);
    if (old.length <= 17) break;
    const next = `${sliceSafe(old, Math.max(16, Math.floor(old.length / 2)))}…`;
    if (next.length >= old.length) break;
    (big.holder as Record<string | number, unknown>)[big.key] = next;
    total -= JSON.stringify(old).length - JSON.stringify(next).length;
    cut = true;
  }
  return cut ? { ...obj, _truncated: true } : obj;
}

/**
 * Round identity of each folded call (the assistant entry's own timestamp). A call repeats only when the SAME round
 * is delivered again under another entry id; providers that reuse ids across rounds (DeepSeek's per-response
 * `call_0`) yield a different round (timestamp) each time and must keep every call.
 */
const callRound = new WeakMap<object, number>();
/** The uncapped arguments of each folded call (the capped `args` on the message cannot rebuild an object). */
const callFullArgs = new WeakMap<object, unknown>();

function roundHasCall(list: readonly ThreadMessage[], round: number, id: string): boolean {
  for (let i = list.length - 1; i >= 0; i--) {
    const tools = list[i]!.tools ?? [];
    for (let j = tools.length - 1; j >= 0; j--) {
      const at = callRound.get(tools[j]!);
      if (at === round && tools[j]!.callId === id) return true;
      if (at !== undefined && at < round) return false;
    }
  }
  return false;
}

/** Fold one engine entry into the list: user/assistant messages (rounds merged), tool results onto their call. */
export function applyEntry(list: ThreadMessage[], entry: Entry, now: () => Date = () => new Date()): void {
  settleCut(list, entry);
  if (isDividerKind(entry.kind)) {
    // A compaction marker: its own row (assistant role, empty text) so paging and ordering need no new machinery.
    const msg = entry.model?.[0] as { timestamp?: number } | undefined;
    const reset = entry.kind === RESET_KIND;
    const reason = reset ? "fresh-start" : (entry.data as { reason?: unknown } | undefined)?.reason;
    list.push({
      id: `entry-${entry.id}`,
      role: "assistant",
      text: "",
      at: (typeof msg?.timestamp === "number" ? new Date(msg.timestamp) : now()).toISOString(),
      compaction: { summary: reset ? entryText(entry).trim() : compactionSummary(entry), ...(typeof reason === "string" ? { reason } : {}) },
    });
    return;
  }
  if (entry.kind === "pi.assistant") {
    const msg = entry.model?.[0] as { timestamp?: number; stopReason?: string; model?: string } | undefined;
    if (!msg) return;
    const blocks = blocksOf(entry);
    const roundText = blocks
      .filter((b) => b.type === "text")
      .map((b) => b.text ?? "")
      .join("");
    // A call is skipped only as a REPLAY of its own round (same callId and round timestamp), not because an earlier round or turn used the id.
    const round = typeof msg.timestamp === "number" ? msg.timestamp : undefined;
    const isReplay = (id: string): boolean => round !== undefined && roundHasCall(list, round, id);
    const all = blocks.filter((b) => b.type === "toolCall" && b.id);
    const calls = all.filter((b) => !isReplay(b.id!));
    if (all.length > 0 && calls.length === 0) return; // the whole round is a replay
    if (roundText === "" && calls.length === 0) return;
    const last = list.at(-1);
    const target: ThreadMessage =
      last && last.role === "assistant" && !last.compaction && msg.model !== "notice"
        ? last
        : { id: `entry-${entry.id}`, role: "assistant", text: "", at: (typeof msg.timestamp === "number" ? new Date(msg.timestamp) : now()).toISOString() };
    if (target !== last) list.push(target);
    if (msg.stopReason === "aborted") markCut(list, target, target !== last);
    const base = roundText === "" ? target.text.length : target.text === "" ? 0 : target.text.length + 2;
    let before = 0;
    for (const b of blocks) {
      if (b.type === "text") before += (b.text ?? "").length;
      else if (b.type === "toolCall" && b.id && !isReplay(b.id)) {
        const call = { callId: b.id, name: b.name ?? "tool", args: capArgs(b.arguments ?? {}), textOffset: base + before };
        if (round !== undefined) callRound.set(call, round);
        (target.tools ??= []).push(call);
        // Only object tools need their uncapped args (to build the object); don't pin every call's arguments.
        if (objectFromCall(b.name, b.arguments) || pinFromCall(b.name, b.arguments)) callFullArgs.set(call, b.arguments);
      }
    }
    if (roundText !== "") target.text = target.text === "" ? roundText : `${target.text}\n\n${roundText}`;
    return;
  }
  if (entry.kind.startsWith("pi.tool")) {
    const msg = entry.model?.[0] as { toolCallId?: string; isError?: boolean } | undefined;
    if (!msg?.toolCallId) return;
    for (let i = list.length - 1; i >= 0; i--) {
      // The newest UNRESOLVED call with this id (ids get reused); a replayed result for a resolved call lands on the newest one.
      const matches = (list[i].tools ?? []).filter((c) => c.callId === msg.toolCallId);
      const call = [...matches].reverse().find((c) => c.result === undefined) ?? matches.at(-1);
      if (!call) continue;
      const first = call.result === undefined; // a replayed result must not count twice
      const text = blocksOf(entry)
        .filter((b) => b.type === "text")
        .map((b) => b.text ?? "")
        .join("");
      call.result = sliceSafe(text, TOOL_CAP);
      if (text.length > TOOL_CAP) call.resultTruncated = true;
      call.isError = msg.isError === true;
      const pin = first && !call.isError ? pinFromCall(call.name, callFullArgs.get(call)) : undefined;
      if (pin) {
        // A pin action rewrites pinned/pinRev on the object and counts as its latest event (seq), but leaves rev and data.
        const byId = objectsById(list);
        const prior = byId.get(pin.objectId);
        if (prior) {
          const seq = Math.max(0, ...[...byId.values()].map((o) => o.seq ?? 0)) + 1;
          Object.assign(prior, { pinned: pin.pinned, pinRev: (prior.pinRev ?? 0) + 1, seq });
        }
      }
      const obj = first && !call.isError ? objectFromCall(call.name, callFullArgs.get(call)) : undefined;
      if (obj) {
        // A revision replaces the object where it first appeared (latest rev wins); a new id lands with its call.
        // Invariant: every upsert (new or revision) rewrites `seq` on the kept object, so max(seq) over the thread is
        // always the latest upsert's ordinal, and a failed or replayed call (skipped above) never moves seq or rev.
        const byId = objectsById(list);
        const seq = Math.max(0, ...[...byId.values()].map((o) => o.seq ?? 0)) + 1; // this upsert's thread-wide ordinal
        const prior = byId.get(obj.objectId);
        const { pinned, ...shown } = obj;
        const pinFields = (was?: number) => (pinned !== undefined ? { pinned, pinRev: (was ?? 0) + 1 } : {});
        if (prior) Object.assign(prior, { type: obj.type, data: obj.data, rev: prior.rev + 1, seq, ...pinFields(prior.pinRev) });
        else
          (list[i].objects ??= []).push({ ...shown, rev: 1, seq, ...pinFields(), ...(call.textOffset !== undefined ? { textOffset: call.textOffset } : {}) });
      }
      const card = cardOfToolMessage(entry.model?.[0]);
      if (card?.revises && card.meta?.withdraw) {
        const calls = list.flatMap((m) => m.tools ?? []).reverse();
        const asked = calls.find((c) => c.callId === card.revises && c.card && !c.closed);
        if (asked) Object.assign(asked, { dismissed: true, closed: "superseded", withdrawn: true });
      }
      // An ask_revise result carries a card only as its payload: the call is not itself a pending card.
      if (card && !card.revises) call.card = card;
      return;
    }
    return;
  }
  if (entry.kind === CARD_ANSWER_KIND) {
    // A card answer is not a chat message: it resolves the call that raised the card (the answer is that call's result).
    for (const { callId, answers, skipped, note } of (entry.data as unknown as CardAnswerData | undefined)?.cards ?? []) {
      for (let i = list.length - 1; i >= 0; i--) {
        const call = [...(list[i].tools ?? [])].reverse().find((c) => c.callId === callId);
        if (!call) continue;
        delete call.withdrawn;
        delete call.dismissed;
        if (skipped) {
          // `dismissed` stays true for clients that predate `closed`.
          call.dismissed = true;
          call.closed = "skipped";
          call.result = SKIPPED_RESULT;
          call.isError = false;
          break;
        }
        call.answer = answers;
        if (note) call.note = note;
        call.closed = "answered";
        call.result = call.card
          ? visibleFields(call.card, answers)
              .map((f) => answerValue(f, answers[f.id]))
              .join("; ")
          : Object.values(answers)
              .map((a) => String(a.value))
              .join("; ");
        call.isError = false;
        break;
      }
    }
    return;
  }
  const m = messageFromEntry(entry, now);
  if (m) {
    // A plain user message supersedes every card still waiting: they are skipped, not answerable.
    if (m.role === "user") {
      // Only messages after the previous user message can hold cards still waiting (earlier ones were dismissed then).
      const replaced: SupersededCard[] = [];
      for (let i = list.length - 1; i >= 0 && list[i].role !== "user"; i--) {
        for (const call of list[i].tools ?? []) {
          if (!call.card || call.answer || call.closed || survivesMessage(call.card)) continue;
          Object.assign(call, { dismissed: true, closed: "superseded" });
          replaced.push({ tool: call.card.tool, callId: call.callId, ...(call.card.paged ? { paged: true as const } : {}) });
        }
      }
      // wolfd put a note for exactly these cards at the head of the message (server.ts submit): the operator sees what they typed.
      if (replaced.length) m.text = stripSupersededNotes(m.text, replaced);
      // After the superseded notes: wolfd puts notes, then the notice, then a /<skill> block, then the text.
      m.text = stripSkillBlock(stripTaskNotice(stripOpenNotes(m.text)));
    }
    list.push(m);
  }
}

/** Every object in the list by id (one entry per id by construction). */
function objectsById(list: readonly ThreadMessage[]): Map<string, ThreadObject> {
  const out = new Map<string, ThreadObject>();
  for (const m of list) for (const o of m.objects ?? []) out.set(o.objectId, o);
  return out;
}

export function messagesFromEntries(entries: readonly Entry[]): ThreadMessage[] {
  const out: ThreadMessage[] = [];
  for (const e of entries) applyEntry(out, e);
  return out;
}

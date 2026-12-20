import { describe, expect, it, vi } from "vitest";
import { withDroppedCallNet } from "@wolfpack/engine/providers/dropped-call.js";
import { subAgentHead } from "@wolfpack/engine/notices/injected-text.js";
import { supersededNotes } from "@wolfpack/engine/notices/superseded-note.js";
import { answerText } from "../cards/cards.js";
import { describeChange } from "@wolfpack/prompts";

// Split from the engine's dropped-call.test.ts: it needs the wolfd card and task-notice producers (clean-up lane 5).
const usage = (n: number) => ({ input: n, output: n, cacheRead: n, cacheWrite: n, totalTokens: 4 * n, cost: { input: n, output: n, cacheRead: n, cacheWrite: n, total: 4 * n } });
const msg = (content: any[]) => ({ role: "assistant", content, stopReason: "stop", usage: usage(1) });
const done = (m: any) => ({ type: "done", reason: m.stopReason, message: m });
const rounds = (...r: Array<(...a: any[]) => any>) => { let i = 0; return vi.fn((...a: any[]) => r[Math.min(i++, r.length - 1)](...a)); };
const collect = async (s: any) => { const o: any[] = []; for await (const e of s) o.push(e); return o; };
const textRound = (text: string) => () =>
  (async function* () {
    yield { type: "start" };
    yield { type: "text_start", contentIndex: 0 };
    yield { type: "text_delta", contentIndex: 0, delta: text };
    yield { type: "text_end", contentIndex: 0 };
    yield done(msg([{ type: "text", text }]));
  })();
const real = textRound("Started the worker; expect a report in a few minutes.");

describe("withDroppedCallNet with wolfd-injected user text (work-wolfpack-7g4ZFMJ)", () => {
    it("retries an empty ack once when the turn began with wolfd-injected user text (ask result, superseded note, task notice, sub-agent delivery)", async () => {
      // The real producers' output, not hand-copied strings.
      const card = { tool: "ask", fields: [{ id: "a", kind: "free-text" as const, label: "A" }] };
      const snap = { workId: "w", stage: "a", record: "r" };
      const injected = [
        answerText([{ callId: "c1", card, answers: {}, skipped: true }]),
        answerText([{ callId: "c1", card, answers: { a: { value: "x" } } }]),
        answerText([{ callId: "c1", card: { ...card, paged: true }, answers: { a: { value: "x" } } }]),
        `${supersededNotes([{ callId: "c1", tool: "ask" }])}actually do X`,
        `${describeChange(snap, { ...snap, stage: "b" })}\n\nhello`,
        `${subAgentHead("scout", "completed")}2m 1s).\n\nfound it`,
        `${subAgentHead("scout", "failed")}2m 1s: boom`,
        `${subAgentHead("scout", "merge")}merged`,
      ];
      for (const text of injected) {
        const q = rounds(textRound("No response requested."), real);
        const events = await collect(withDroppedCallNet(q, vi.fn())({}, { messages: [{ role: "user", content: text }] }, {}));
        expect(events.at(-1).message.content[0].text).toBe("Started the worker; expect a report in a few minutes.");
      }
    });
});

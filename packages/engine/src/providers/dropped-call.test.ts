import { describe, expect, it, vi } from "vitest";
import { roundNotes } from "./max-turns.js";
import { DROPPED_CALL_MESSAGE, EMPTY_ACK_MESSAGE, EMPTY_ACK_NUDGE, NEUTRAL_LINE, withDroppedCallNet } from "./dropped-call.js";

const usage = (n: number) => ({
  input: n,
  output: n,
  cacheRead: n,
  cacheWrite: n,
  totalTokens: 4 * n,
  cost: { input: n, output: n, cacheRead: n, cacheWrite: n, total: 4 * n },
});
const msg = (content: any[], u = usage(1), stopReason = "stop") => ({ role: "assistant", content, stopReason, usage: u });
const done = (m: any) => ({ type: "done", reason: m.stopReason, message: m });
// A fake inner round: runs inside the round slot like the real one; `rewrite` marks a max-turns rewrite.
const round = (events: any[], rewrite?: string) => () => {
  const slot = roundNotes.getStore();
  if (slot && rewrite) slot.rewrite = rewrite;
  return (async function* () {
    yield* events;
  })();
};
const rounds = (...r: Array<(...a: any[]) => any>) => {
  let i = 0;
  return vi.fn((...a: any[]) => r[Math.min(i++, r.length - 1)](...a));
};
const collect = async (s: any) => {
  const o: any[] = [];
  for await (const e of s) o.push(e);
  return o;
};
const dropped = (u = usage(1), extra: any[] = []) => round([{ type: "start" }, ...extra, done(msg([], u))], "blocks=[tool_use]");
const toolDone = round([{ type: "start" }, done(msg([{ type: "toolCall", id: "t", name: "add", arguments: {} }], usage(2), "toolUse"))]);

describe("withDroppedCallNet (work-wolfpack-7g4ZFMJ)", () => {
  it("ends with one error event when the inner stream ends without done or error, and does not retry", async () => {
    const q = rounds(round([{ type: "start" }], "blocks=[tool_use]"));
    const events = await collect(withDroppedCallNet(q, vi.fn())({}, {}, {}));
    expect(events.filter((e) => e.type === "error")).toHaveLength(1);
    expect(events.at(-1).error.stopReason).toBe("error");
    expect(q).toHaveBeenCalledTimes(1);
  });

  it("streams thinking live: a thinking delta reaches the consumer before the round's done", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const slow = () =>
      (async function* () {
        yield { type: "start" };
        yield { type: "thinking_start", contentIndex: 0 };
        yield { type: "thinking_delta", contentIndex: 0, delta: "hmm" };
        await gate;
        yield done(msg([{ type: "text", text: "hi" }]));
      })();
    const iter = withDroppedCallNet(slow, vi.fn())({}, {}, {})[Symbol.asyncIterator]();
    const seen: string[] = [];
    for (let i = 0; i < 3; i++) seen.push((await iter.next()).value.type);
    expect(seen).toEqual(["start", "thinking_start", "thinking_delta"]);
    release();
  });

  it("does not retry a dropped round once thinking was shown; it ends with the visible error", async () => {
    const q = rounds(dropped(usage(1), [{ type: "thinking_start", contentIndex: 0 }]), toolDone);
    const events = await collect(withDroppedCallNet(q, vi.fn())({}, {}, {}));
    expect(events.at(-1)).toMatchObject({ type: "error", error: { stopReason: "error", errorMessage: DROPPED_CALL_MESSAGE } });
  });

  it("retries silently when nothing visible was emitted, with one start and the dropped attempt's usage added", async () => {
    const events = await collect(withDroppedCallNet(rounds(dropped(usage(1)), toolDone), vi.fn())({}, {}, {}));
    expect(events.filter((e) => e.type === "start")).toHaveLength(1);
    const final = events.at(-1);
    expect(final.type).toBe("done");
    expect(final.message.usage).toEqual(usage(3));
  });

  it("does not retry after the signal is aborted; it ends with the aborted error", async () => {
    const ac = new AbortController();
    const q = rounds(() => {
      ac.abort();
      return dropped()();
    }, toolDone);
    const events = await collect(withDroppedCallNet(q, vi.fn())({}, {}, { signal: ac.signal }));
    expect(events.at(-1)).toMatchObject({ type: "error", reason: "aborted", error: { stopReason: "aborted", errorMessage: "aborted" } });
  });

  describe("empty acknowledgement after tool results", () => {
    const toolCtx = {
      messages: [
        { role: "user", content: "go" },
        { role: "toolResult", toolName: "agent", content: [{ type: "text", text: "launched" }] },
      ],
    };
    const userCtx = { messages: [{ role: "user", content: "hi" }] };
    const textRound =
      (text: string, deltas: string[] = [text], u = usage(1)) =>
      () =>
        (async function* () {
          yield { type: "start" };
          yield { type: "text_start", contentIndex: 0 };
          for (const d of deltas) yield { type: "text_delta", contentIndex: 0, delta: d };
          yield { type: "text_end", contentIndex: 0 };
          yield done(msg([{ type: "text", text }], u));
        })();
    const real = textRound("Started the worker; expect a report in a few minutes.");

    it("retries a tool_results empty ack once with the continue prompt, returns the retry's output, and never streams the phrase", async () => {
      const q = rounds(textRound("No response requested.", ["No resp", "onse requested."]), real);
      const events = await collect(withDroppedCallNet(q, vi.fn())({}, toolCtx, {}));
      const retried = q.mock.calls[1][1].messages;
      expect(retried).toHaveLength(2); // no standalone user turn added
      expect(retried.at(-1)).toMatchObject({
        role: "toolResult",
        content: [
          { type: "text", text: "launched" },
          { type: "text", text: EMPTY_ACK_NUDGE },
        ],
      });
      expect(EMPTY_ACK_NUDGE).not.toContain("If more work remains"); // not the bridge's continue prompt the model already ignored
      expect(events.at(-1).message.content[0].text).toBe("Started the worker; expect a report in a few minutes.");
      expect(
        events
          .filter((e) => e.type === "text_delta")
          .map((e) => e.delta)
          .join(""),
      ).not.toMatch(/no response/i);
      expect(events.at(-1).message.usage).toEqual(usage(2));
    });

    it("ends with a visible error when the retry is an empty ack too", async () => {
      const q = rounds(textRound("No response requested."));
      const events = await collect(withDroppedCallNet(q, vi.fn())({}, toolCtx, {}));
      expect(q).toHaveBeenCalledTimes(2);
      expect(events.at(-1)).toMatchObject({ type: "error", error: { stopReason: "error", errorMessage: EMPTY_ACK_MESSAGE } });
    });

    const text = (events: any[]) =>
      events
        .filter((e) => e.type === "text_delta")
        .map((e) => e.delta)
        .join("");

    it("ends an owner-prompt ack as a normal done with the neutral line, no retry and no phrase streamed", async () => {
      // test-change: the bare phrase after an owner "ok" used to end silently, then with an error; now a neutral done (work-wolfpack-xPxEQt7)
      const q = rounds(textRound("No response requested.", ["No resp", "onse requested."]));
      const events = await collect(withDroppedCallNet(q, vi.fn())({}, { messages: [{ role: "user", content: "ok" }] }, {}));
      expect(q).toHaveBeenCalledTimes(1);
      expect(text(events)).toBe(NEUTRAL_LINE);
      expect(events.at(-1)).toMatchObject({ type: "done", message: { content: [{ type: "text", text: NEUTRAL_LINE }] } });
    });

    it("never streams the phrase when the bridge sends text deltas with no text_start (work-wolfpack-OL5hocm)", async () => {
      const bare = () =>
        (async function* () {
          yield { type: "start" };
          yield { type: "text_delta", contentIndex: 0, delta: "No response requested." };
          yield done(msg([{ type: "text", text: "No response requested." }]));
        })();
      const events = await collect(withDroppedCallNet(rounds(bare), vi.fn())({}, { messages: [{ role: "user", content: "ok" }] }, {}));
      expect(text(events)).toBe(NEUTRAL_LINE);
    });

    it("gives the neutral line an index past every streamed block when an ack follows thinking", async () => {
      const r = () =>
        (async function* () {
          yield { type: "start" };
          yield { type: "text_start", contentIndex: 0 };
          yield { type: "text_delta", contentIndex: 0, delta: "No response requested." };
          yield { type: "text_end", contentIndex: 0 };
          yield { type: "thinking_start", contentIndex: 1 };
          yield { type: "thinking_end", contentIndex: 1 };
          yield done(
            msg([
              { type: "text", text: "No response requested." },
              { type: "thinking", thinking: "hm" },
            ]),
          );
        })();
      const events = await collect(withDroppedCallNet(rounds(r), vi.fn())({}, { messages: [{ role: "user", content: "ok" }] }, {}));
      const starts = events.filter((e) => e.type === "text_start" || e.type === "thinking_start").map((e) => e.contentIndex);
      expect(starts).toEqual([1, 2]);
      expect(text(events)).toBe(NEUTRAL_LINE);
    });

    it("streams an owner reply that starts with 'No' unchanged, in order, and a reply of exactly 'No'", async () => {
      const long = "No, that is not the cause; the lock was held by the sweep.";
      const e1 = await collect(
        withDroppedCallNet(rounds(textRound(long, ["No", ", that is not ", "the cause; the lock was held by the sweep."])), vi.fn())({}, userCtx, {}),
      );
      expect(e1.filter((e) => e.type === "text_delta").map((e) => e.delta)).toEqual(["No", ", that is not ", "the cause; the lock was held by the sweep."]);
      expect(e1.at(-1)).toMatchObject({ type: "done", message: { content: [{ type: "text", text: long }] } });
      const e2 = await collect(withDroppedCallNet(rounds(textRound("No")), vi.fn())({}, userCtx, {}));
      expect(text(e2)).toBe("No");
      expect(e2.at(-1)).toMatchObject({ type: "done", message: { content: [{ type: "text", text: "No" }] } });
    });

    it("treats an ack with a non-stop stopReason (length) as an empty ack too", async () => {
      const r = () =>
        (async function* () {
          yield { type: "start" };
          yield done(msg([{ type: "text", text: "No response requested." }], usage(1), "length"));
        })();
      const events = await collect(withDroppedCallNet(rounds(r), vi.fn())({}, toolCtx, {}));
      expect(events.at(-1)).toMatchObject({ type: "error", error: { errorMessage: EMPTY_ACK_MESSAGE } });
    });

    it("ends as done with the real text kept when the ack is a trailing block after it, and the ack never streams", async () => {
      const r = () =>
        (async function* () {
          yield { type: "start" };
          yield { type: "text_start", contentIndex: 0 };
          yield { type: "text_delta", contentIndex: 0, delta: "Checking the result." };
          yield { type: "text_end", contentIndex: 0 };
          yield { type: "text_start", contentIndex: 1 };
          yield { type: "text_delta", contentIndex: 1, delta: "No response requested." };
          yield { type: "text_end", contentIndex: 1 };
          yield done(
            msg([
              { type: "text", text: "Checking the result." },
              { type: "text", text: "No response requested." },
            ]),
          );
        })();
      const q = rounds(r);
      const events = await collect(withDroppedCallNet(q, vi.fn())({}, toolCtx, {}));
      expect(q).toHaveBeenCalledTimes(1);
      expect(text(events)).toBe("Checking the result.");
      expect(events.at(-1)).toMatchObject({ type: "done", message: { content: [{ type: "text", text: "Checking the result." }] } });
    });

    it("does not treat an ack that is not the last text block as an ack", async () => {
      const r = () =>
        (async function* () {
          yield { type: "start" };
          yield { type: "text_start", contentIndex: 0 };
          yield { type: "text_delta", contentIndex: 0, delta: "No response requested." };
          yield { type: "text_end", contentIndex: 0 };
          yield { type: "text_start", contentIndex: 1 };
          yield { type: "text_delta", contentIndex: 1, delta: "Done: merged." };
          yield { type: "text_end", contentIndex: 1 };
          yield done(
            msg([
              { type: "text", text: "No response requested." },
              { type: "text", text: "Done: merged." },
            ]),
          );
        })();
      const q = rounds(r);
      const events = await collect(withDroppedCallNet(q, vi.fn())({}, toolCtx, {}));
      expect(q).toHaveBeenCalledTimes(1);
      expect(events.at(-1).type).toBe("done");
      expect(events.at(-1).message.content.at(-1).text).toBe("Done: merged.");
    });

    it("does not retry an ack to an owner message that only looks like wolfd text (merge:, Task update:, quoted mid-text)", async () => {
      for (const text of ["merge: x", "Task update: ship it", 'please explain: Sub-agent "a" completed (1s)', "the user skipped your question"]) {
        const q = rounds(textRound("No response requested."));
        const events = await collect(withDroppedCallNet(q, vi.fn())({}, { messages: [{ role: "user", content: text }] }, {}));
        expect(q, text).toHaveBeenCalledTimes(1);
        expect(events.at(-1), text).toMatchObject({ type: "done", message: { content: [{ type: "text", text: NEUTRAL_LINE }] } }); // test-change: no retry; the ack now ends as a neutral done (work-wolfpack-xPxEQt7)
      }
    });

    it("still retries, then ends with the visible error, when dropping the session file rejects", async () => {
      const forget = vi.fn(async () => {
        throw new Error("disk gone");
      });
      const q = rounds(textRound("No response requested."), real);
      const events = await collect(withDroppedCallNet(q, vi.fn(), forget)({}, toolCtx, { sessionId: "s1" }));
      expect(events.at(-1).message.content[0].text).toBe("Started the worker; expect a report in a few minutes.");
      const q2 = rounds(textRound("No response requested."));
      const e2 = await collect(withDroppedCallNet(q2, vi.fn(), forget)({}, toolCtx, { sessionId: "s1" }));
      expect(e2.at(-1)).toMatchObject({ type: "error", error: { errorMessage: EMPTY_ACK_MESSAGE } });
      expect(EMPTY_ACK_MESSAGE).toContain("twice");
    });

    it("never puts the dropped ack into the retry's context", async () => {
      const q = rounds(textRound("No response requested."), real);
      await collect(withDroppedCallNet(q, vi.fn())({}, toolCtx, {}));
      const retryCtx = q.mock.calls[1][1];
      expect(retryCtx.messages.filter((m: any) => m.role === "assistant")).toEqual([]);
      expect(toolCtx.messages).toHaveLength(2);
    });

    it("drops the bridge's session file for the session when an ack is caught, before the retry runs and when the retry fails too", async () => {
      // Claude Code writes the ack itself as a <synthetic> record the bridge's verify skips, so a resumed file would replay it.
      const order: string[] = [];
      const forget = vi.fn(async (sid: string) => {
        order.push(`forget ${sid}`);
      });
      const q = vi.fn(() => {
        order.push("round");
        return textRound("No response requested.")();
      });
      await collect(withDroppedCallNet(q, vi.fn(), forget)({}, toolCtx, { sessionId: "s1" }));
      expect(order).toEqual(["round", "forget s1", "round", "forget s1"]);
    });

    it("after thinking was shown, an empty ack ends with the visible error (no duplicate blocks)", async () => {
      const thinkAck = () =>
        (async function* () {
          yield { type: "start" };
          yield { type: "thinking_start", contentIndex: 0 };
          yield { type: "thinking_end", contentIndex: 0 };
          yield { type: "text_start", contentIndex: 1 };
          yield { type: "text_delta", contentIndex: 1, delta: "No response requested." };
          yield { type: "text_end", contentIndex: 1 };
          yield done(
            msg([
              { type: "thinking", thinking: "hm" },
              { type: "text", text: "No response requested." },
            ]),
          );
        })();
      const q = rounds(thinkAck, real);
      const events = await collect(withDroppedCallNet(q, vi.fn())({}, toolCtx, {}));
      expect(events.at(-1)).toMatchObject({ type: "error", error: { errorMessage: EMPTY_ACK_MESSAGE } });
    });

    it("streams a longer real reply that contains the phrase without retrying", async () => {
      const text = "No response requested was the old bug; fixed now.";
      const q = rounds(textRound(text, ["No response ", "requested was the old bug; ", "fixed now."]));
      const events = await collect(withDroppedCallNet(q, vi.fn())({}, toolCtx, {}));
      expect(q).toHaveBeenCalledTimes(1);
      expect(
        events
          .filter((e) => e.type === "text_delta")
          .map((e) => e.delta)
          .join(""),
      ).toBe(text);
    });
  });
});

describe("withDroppedCallNet log prefix", () => {
  it("logs with the wrapped provider id", async () => {
    const log = vi.fn();
    const q = round([{ type: "start" }, done(msg([{ type: "text", text: "hello there" }]))]);
    await collect(withDroppedCallNet(q, log)({ provider: "x" }, {}, {}));
    expect(log).toHaveBeenCalledWith("x: END TURN text length=11");
  });
  it("uses the id on the DROPPED and EMPTY ACK lines, and falls back when the model has no provider", async () => {
    const log = vi.fn();
    await collect(withDroppedCallNet(rounds(dropped(), toolDone), log)({ provider: "x" }, {}, {}));
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/^x: DROPPED TOOL CALL \(attempt 1\)/));
    const logAck = vi.fn();
    const ack = () =>
      (async function* () {
        yield { type: "start" };
        yield done(msg([{ type: "text", text: "No response requested." }]));
      })();
    const ctx = {
      messages: [
        { role: "user", content: "go" },
        { role: "toolResult", toolName: "agent", content: [{ type: "text", text: "ok" }] },
      ],
    };
    await collect(withDroppedCallNet(ack, logAck)({ provider: "x" }, ctx, {}));
    expect(logAck).toHaveBeenCalledWith("x: EMPTY ACK (attempt 1)");
    const log2 = vi.fn();
    await collect(withDroppedCallNet(rounds(dropped(), toolDone), log2)({}, {}, {}));
    expect(log2).toHaveBeenCalledWith(expect.stringMatching(/^claude-stateless: DROPPED TOOL CALL/));
  });
});

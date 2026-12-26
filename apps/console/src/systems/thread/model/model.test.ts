/** Seam: src/systems/thread/model (reduceThread): ThreadEvent sequences against literal view states. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { activityLabel, emptyThreadView, reduceThread } from "./index.ts";

const env = (id: number) => ({ id, threadId: "howler/f1", at: "2026-12-03T10:00:00.000Z", actor: { kind: "wolf" } });
const ev = (id: number, rest: Record<string, unknown>) => ({ ...env(id), ...rest }) as never;
const detail = {
  id: "howler/f1",
  wolf: "howler",
  kind: "feature",
  title: "F",
  messages: [{ id: "m1", role: "user", text: "hi", at: "2026-12-03T09:00:00.000Z" }],
  busy: false,
  lastEventId: 4,
};

describe("reduceThread", () => {
  it("streams a turn into one assistant message and settles it at turn-end", () => {
    let s = reduceThread(emptyThreadView, ev(1, { type: "snapshot", upToId: 4, thread: detail }));
    assert.equal(s.messages.length, 1);
    assert.equal(s.lastEventId, 4);
    s = reduceThread(s, ev(5, { type: "turn-start", turnId: "t1" }));
    assert.equal(s.busy, true);
    s = reduceThread(s, ev(6, { type: "text-delta", turnId: "t1", text: "Hel" }));
    s = reduceThread(s, ev(7, { type: "text-delta", turnId: "t1", text: "lo" }));
    s = reduceThread(s, ev(8, { type: "tool-start", turnId: "t1", callId: "c1", name: "bash", args: { cmd: "ls" } }));
    s = reduceThread(s, ev(9, { type: "tool-end", turnId: "t1", callId: "c1", result: "ok", isError: false }));
    assert.equal(s.live?.text, "Hello");
    s = reduceThread(s, ev(10, { type: "turn-end", turnId: "t1", reason: "complete" }));
    assert.equal(s.busy, false);
    assert.equal(s.live, null);
    const last = s.messages[s.messages.length - 1]!;
    assert.equal(last.role, "assistant");
    assert.equal(last.text, "Hello");
    assert.deepEqual(last.tools, [{ callId: "c1", name: "bash", args: { cmd: "ls" }, result: "ok", isError: false, textOffset: 5, ended: true }]);
    assert.equal(s.lastEventId, 10);
  });

  it("ignores an event it already folded and keeps cards by callId until settled", () => {
    let s = reduceThread(emptyThreadView, ev(1, { type: "snapshot", upToId: 4, thread: detail }));
    const card = { callId: "k1", threadId: "howler/f1", card: { tool: "ask", fields: [] } };
    s = reduceThread(s, ev(5, { type: "card-pending", card }));
    s = reduceThread(s, ev(6, { type: "card-pending", card: { ...card, heldSkip: true } }));
    assert.equal(s.cards.length, 1);
    assert.equal(s.cards[0]!.heldSkip, true);
    const again = reduceThread(s, ev(6, { type: "card-settled", callId: "k1", outcome: "answered" }));
    assert.equal(again.cards.length, 1);
    s = reduceThread(s, ev(7, { type: "card-settled", callId: "k1", outcome: "answered" }));
    assert.deepEqual(s.cards, []);
  });

  it("a snapshot discards what the view held and rebuilds from the thread and the turn in flight", () => {
    let s = reduceThread(emptyThreadView, ev(1, { type: "snapshot", upToId: 4, thread: detail }));
    s = reduceThread(s, ev(5, { type: "turn-start", turnId: "t1" }));
    s = reduceThread(s, ev(6, { type: "text-delta", turnId: "t1", text: "old" }));
    s = reduceThread(
      s,
      ev(20, { type: "snapshot", upToId: 19, thread: { ...detail, busy: true, lastEventId: 19, pendingCards: [] }, inFlight: { turnId: "t2", text: "new" } }),
    );
    assert.equal(s.live?.turnId, "t2");
    assert.equal(s.live?.text, "new");
    assert.equal(s.busy, true);
    assert.equal(s.lastEventId, 19);
    const next = reduceThread(s, ev(18, { type: "text-delta", turnId: "t2", text: "stale" }));
    assert.equal(next.live?.text, "new");
  });

  it("a mid-turn snapshot whose detail already holds the turn's corrected text shows it once, after turn-end too", () => {
    const before = { id: "m0", role: "assistant", text: "earlier answer", at: "2026-12-03T09:10:00.000Z" };
    const final = { id: "m2", role: "assistant", text: "the real answer", at: "2026-12-03T09:30:05.000Z" };
    const thread = { ...detail, busy: true, lastEventId: 9, turnStartedAt: "2026-12-03T09:30:00.000Z", messages: [...detail.messages, before, final] };
    let s = reduceThread(emptyThreadView, ev(1, { type: "snapshot", upToId: 9, thread, inFlight: { turnId: "t2", text: "the real answer" } }));
    assert.deepEqual(
      s.messages.map((m) => m.text),
      ["hi", "earlier answer"],
    );
    assert.equal(s.live?.text, "the real answer");
    s = reduceThread(s, ev(10, { type: "turn-end", turnId: "t2", reason: "complete" }));
    assert.deepEqual(
      s.messages.map((m) => m.text),
      ["hi", "earlier answer", "the real answer"],
    );
  });

  it("a snapshot with a turn in flight keeps the tools the detail carries for that turn", () => {
    const running = {
      id: "live-t2",
      role: "assistant",
      text: "",
      at: "2026-12-03T09:30:00.000Z",
      tools: [{ callId: "c9", name: "bash", args: { cmd: "ls" } }],
    };
    let s = reduceThread(
      emptyThreadView,
      ev(1, {
        type: "snapshot",
        upToId: 9,
        thread: { ...detail, busy: true, lastEventId: 9, messages: [...detail.messages, running] },
        inFlight: { turnId: "t2", text: "so far" },
      }),
    );
    assert.deepEqual(s.live?.tools, running.tools);
    assert.equal(s.messages.length, 1); // the partial turn is the live one, not also a message
    s = reduceThread(s, ev(10, { type: "tool-end", turnId: "t2", callId: "c9", result: "done", isError: false }));
    assert.deepEqual(s.live?.tools, [{ callId: "c9", name: "bash", args: { cmd: "ls" }, result: "done", isError: false, ended: true }]);
  });

  it("a late tool or text event after turn-end does not open a ghost busy turn", () => {
    let s = reduceThread(emptyThreadView, ev(1, { type: "snapshot", upToId: 4, thread: detail }));
    s = reduceThread(s, ev(5, { type: "turn-start", turnId: "t1" }));
    s = reduceThread(s, ev(6, { type: "turn-end", turnId: "t1", reason: "complete" }));
    s = reduceThread(s, ev(7, { type: "text-delta", turnId: "t1", text: "late" }));
    s = reduceThread(s, ev(8, { type: "tool-start", turnId: "t1", callId: "c1", name: "bash", args: {} }));
    assert.equal(s.busy, false);
    assert.equal(s.live, null);
    assert.equal(s.lastEventId, 8);
  });

  it("tool-update shows the output so far on the running tool", () => {
    let s = reduceThread(emptyThreadView, ev(1, { type: "snapshot", upToId: 4, thread: detail }));
    s = reduceThread(s, ev(5, { type: "turn-start", turnId: "t1" }));
    s = reduceThread(s, ev(6, { type: "tool-start", turnId: "t1", callId: "c1", name: "bash", args: { cmd: "ls" } }));
    s = reduceThread(s, ev(7, { type: "tool-update", turnId: "t1", callId: "c1", output: "a.txt" }));
    assert.deepEqual(s.live?.tools, [{ callId: "c1", name: "bash", args: { cmd: "ls" }, result: "a.txt", textOffset: 0 }]);
  });

  it("shows an error and ends the running state", () => {
    let s = reduceThread(emptyThreadView, ev(1, { type: "snapshot", upToId: 4, thread: detail }));
    s = reduceThread(s, ev(5, { type: "turn-start", turnId: "t1" }));
    s = reduceThread(s, ev(6, { type: "error", turnId: "t1", message: "boom" }));
    s = reduceThread(s, ev(7, { type: "turn-end", turnId: "t1", reason: "error" }));
    assert.equal(s.error, "boom");
    assert.equal(s.busy, false);
  });
});

describe("activityLabel", () => {
  const run = (events: Record<string, unknown>[]) => {
    let s = reduceThread(emptyThreadView, ev(1, { type: "snapshot", upToId: 4, thread: detail }));
    const labels: (string | null)[] = [];
    events.forEach((e, i) => {
      s = reduceThread(s, ev(5 + i, e));
      labels.push(activityLabel(s));
    });
    return labels;
  };

  it("names the step from turn-start to turn-end and is never empty mid-turn", () => {
    assert.deepEqual(
      run([
        { type: "turn-start", turnId: "t1" },
        { type: "thinking-delta", turnId: "t1", text: "hm" },
        { type: "tool-writing", turnId: "t1", callId: "c1", contentIndex: 1, name: "bash" },
        { type: "tool-start", turnId: "t1", callId: "c1", name: "bash", args: {} },
        { type: "tool-end", turnId: "t1", callId: "c1", result: "ok", isError: false },
        { type: "text-delta", turnId: "t1", text: "done" },
        { type: "turn-end", turnId: "t1", reason: "complete" },
      ]),
      ["Thinking…", "Thinking…", "Writing bash…", "Running bash…", "Working…", "Working…", null],
    );
  });

  it("stays non-empty against an older wolfd that sends no tool-writing", () => {
    assert.deepEqual(
      run([
        { type: "turn-start", turnId: "t1" },
        { type: "thinking-delta", turnId: "t1", text: "hm" },
        { type: "tool-start", turnId: "t1", callId: "c1", name: "read", args: {} },
      ]),
      ["Thinking…", "Thinking…", "Running read…"],
    );
  });
});

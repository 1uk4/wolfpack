/** Seam: systems/thread/model children: state words, settled set, and the elapsed and turn timers (TH-19.4–19.6). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { stateLabel, isSettled, activeChildren, childTimes, formatElapsed } = await import("./children.ts");

const T0 = Date.parse("2026-12-03T10:00:00.000Z");
const iso = (secs: number) => new Date(T0 + secs * 1000).toISOString();

describe("child states", () => {
  it("words each state, with the queue place when known", () => {
    assert.equal(stateLabel({ state: "queued", queuePosition: 2 }), "queued #2");
    assert.equal(stateLabel({ state: "queued" }), "queued");
    assert.equal(stateLabel({ state: "waiting" }), "waiting on parent");
    assert.equal(stateLabel({ state: "running" }), "running");
    assert.equal(stateLabel({ state: "failed" }), "failed");
  });

  it("treats done, failed and stopped as settled, and keeps only the others in the strip", () => {
    const kids = ["queued", "running", "waiting", "done", "failed", "stopped"].map((state) => ({ id: state, state })) as never[];
    assert.deepEqual(
      activeChildren(kids).map((c: { id: string }) => c.id),
      ["queued", "running", "waiting"],
    );
    assert.equal(isSettled({ state: "stopped" }), true);
    assert.equal(isSettled({}), false);
  });

  it("formats 42s, 3m 05s and 1h 02m", () => {
    assert.deepEqual([42_000, 185_000, 3_720_000].map(formatElapsed), ["42s", "3m 05s", "1h 02m"]);
  });
});

describe("child timers", () => {
  it("shows one timer for a child that was never resumed", () => {
    assert.deepEqual(childTimes({ state: "running", startedAt: iso(0), runStartedAt: iso(0) }, T0 + 42_000), { total: "42s" });
  });

  it("adds a turn timer once the child was resumed", () => {
    assert.deepEqual(childTimes({ state: "running", startedAt: iso(0), runStartedAt: iso(600) }, T0 + 672_000), { total: "11m 12s", turn: "1m 12s" });
  });

  it("falls back to one timer on clock skew, a missing field or an unparsable one", () => {
    assert.deepEqual(childTimes({ state: "running", startedAt: iso(100), runStartedAt: iso(50) }, T0 + 160_000), { total: "1m 00s" });
    assert.deepEqual(childTimes({ state: "running", startedAt: iso(0) }, T0 + 5000), { total: "5s" });
    assert.deepEqual(childTimes({ state: "running", startedAt: iso(0), runStartedAt: "junk" }, T0 + 5000), { total: "5s" });
    assert.equal(childTimes({ state: "running" }, T0), null);
  });

  it("stops a settled child's timer at finishedAt", () => {
    assert.deepEqual(childTimes({ state: "done", startedAt: iso(0), finishedAt: iso(90) }, T0 + 9_999_000), { total: "1m 30s" });
  });
});

describe("child pages", () => {
  it("merges pages in order, a later copy of a child replacing the earlier one, and a child that arrived by event before the first page keeps its place", async () => {
    const { mergeChildren } = await import("./children.ts");
    const fromEvent = [{ id: "w/c2", state: "running" }];
    const page1 = [
      { id: "w/c1", state: "done" },
      { id: "w/c2", state: "queued" },
    ];
    const page2 = [{ id: "w/c3", state: "running" }];
    const out = mergeChildren(mergeChildren(fromEvent as never[], page1 as never[]), page2 as never[]);
    assert.deepEqual(
      out.map((c: { id: string; state?: string }) => `${c.id}:${c.state}`),
      ["w/c2:queued", "w/c1:done", "w/c3:running"],
    );
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { featureThreadButtons, featureThreadRunning, progressPanel } from "./threads.ts";

const F = "work-a-Feat001";
const feat = (o: Record<string, unknown> = {}) => ({ id: "t1", wolf: "w1", kind: "feature", boundWorkItem: F, status: "idle", ...o });

describe("featureThreadRunning", () => {
  it("is true for a busy open feature thread, or an idle one with a waiting child", () => {
    assert.equal(featureThreadRunning([feat({ status: "busy" })], F), true);
    assert.equal(featureThreadRunning([feat(), { id: "c1", wolf: "w1", parentThreadId: "t1", state: "waiting" }], F), true);
  });
  it("is false when idle, closed, done-child or bound elsewhere", () => {
    assert.equal(featureThreadRunning([feat(), { id: "c1", wolf: "w1", parentThreadId: "t1", state: "done" }], F), false);
    assert.equal(featureThreadRunning([feat({ status: "busy", closed: true })], F), false);
    assert.equal(featureThreadRunning([feat({ status: "busy", boundWorkItem: "other" })], F), false);
  });
});

describe("featureThreadButtons", () => {
  it("puts wolves with a live thread first, and offers reopen only for a thread the owner closed", () => {
    const out = featureThreadButtons(F, ["a", "b", "c"], [feat({ wolf: "b" }), feat({ id: "t2", wolf: "c", closed: true, closedReason: "Closed by you" })]);
    assert.deepEqual(out, [
      { wolf: "b", state: "open", threadId: "t1" },
      { wolf: "a", state: "none" },
      { wolf: "c", state: "closed", threadId: "t2" },
    ]);
    const grad = featureThreadButtons(F, ["a"], [feat({ wolf: "a", closed: true, closedReason: "graduated" })]);
    assert.equal(grad[0]!.state, "open");
  });
});

describe("progressPanel", () => {
  it("splits commit lines from notes, finds the PR and picks the needs-you thread over a busy one", () => {
    const p = progressPanel(
      {
        id: F,
        title: "T",
        kind: "feature",
        stage: "in_build",
        record: "see https://github.com/o/r/pull/7",
        log: ["note one", "committed abc1234def", "note two"],
      },
      "building",
      [feat({ id: "ta", status: "busy" }), feat({ id: "tb", wolf: "w2", status: "needs-you" })],
    );
    assert.deepEqual(p.commits, ["committed abc1234def"]);
    assert.deepEqual(p.notes, ["note two", "note one"]);
    assert.equal(p.pr, "https://github.com/o/r/pull/7");
    assert.equal(p.thread?.id, "tb");
    assert.equal(p.thread?.live, "needs-you");
    assert.equal(p.wolf, "w2");
    assert.equal(p.tone, "build");
  });
});

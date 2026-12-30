import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { featureThreadButtons, featureThreadRunning, progressPanel, threadButtonLabel } from "./threads.ts";

const F = "work-a-Feat001";
const feat = (o: Record<string, unknown> = {}) => ({ id: "t1", wolf: "w1", kind: "feature", boundWorkItem: F, status: "idle", ...o });
const TASK = "work-a-Task001";

describe("featureThreadRunning", () => {
  it("is true for a busy open feature thread, or an idle one with a waiting child", () => {
    assert.equal(featureThreadRunning([feat({ status: "busy" })], F), true);
    assert.equal(featureThreadRunning([feat(), { id: "c1", wolf: "w1", parentThreadId: "t1", state: "waiting" }], F), true);
  });
  it("is true for a feature whose thread is busy on one of its tasks", () => {
    assert.equal(featureThreadRunning([feat({ status: "busy", boundItem: TASK })], F), true);
  });
  it("is false when idle, closed, done-child or bound elsewhere", () => {
    assert.equal(featureThreadRunning([feat(), { id: "c1", wolf: "w1", parentThreadId: "t1", state: "done" }], F), false);
    assert.equal(featureThreadRunning([feat({ status: "busy", closed: true })], F), false);
    assert.equal(featureThreadRunning([feat({ status: "busy", boundWorkItem: "other" })], F), false);
  });
});

describe("featureThreadButtons", () => {
  it("puts wolves with a live thread first, and offers reopen only for a thread the owner closed", () => {
    const out = featureThreadButtons(
      F,
      ["a", "b", "c"],
      [feat({ wolf: "b" }), feat({ id: "t2", wolf: "c", closed: true, closedReason: "Closed by you" })],
      null,
    );
    assert.deepEqual(out, [
      { wolf: "b", state: "open", threadId: "t1" },
      { wolf: "a", state: "none" },
      { wolf: "c", state: "closed", threadId: "t2" },
    ]);
    const grad = featureThreadButtons(F, ["a"], [feat({ wolf: "a", closed: true, closedReason: "graduated" })], null);
    assert.equal(grad[0]!.state, "open");
  });
});

describe("featureThreadButtons while the thread works on a task", () => {
  it("still counts it as the feature's thread on that wolf", () => {
    assert.deepEqual(featureThreadButtons(F, ["w1"], [feat({ boundItem: TASK })], null), [{ wolf: "w1", state: "open", threadId: "t1" }]);
  });
});

describe("featureThreadButtons by assignee", () => {
  const threads = [feat({ wolf: "b" }), feat({ id: "t2", wolf: "c", closed: true, closedReason: "Closed by you" })];
  const rows = (assignee: string | null | undefined, t = threads) =>
    featureThreadButtons(F, ["a", "b", "c", "d"], t, assignee).map((x) => `${x.wolf}:${x.state}`);
  it("offers a new thread only on the assigned wolf, and keeps every existing thread", () => {
    assert.deepEqual(rows("d"), ["b:open", "c:closed", "d:none"]);
  });
  it("offers a new thread on every wolf when unassigned", () => {
    assert.deepEqual(rows(null), ["b:open", "a:none", "c:closed", "d:none"]);
  });
  it("offers no new thread when the assignee is not a listed wolf or is not loaded yet", () => {
    assert.deepEqual(rows("gone"), ["b:open", "c:closed"]);
    assert.deepEqual(rows(undefined), ["b:open", "c:closed"]);
  });
  it("names a lone button's wolf only when it is not the assignee", () => {
    const only = { wolf: "b", state: "open" as const, threadId: "t1" };
    assert.equal(threadButtonLabel(only, false, "a"), "Go to thread on b");
    assert.equal(threadButtonLabel(only, false, "b"), "Go to thread");
    assert.equal(threadButtonLabel(only, false, null), "Go to thread");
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

describe("progressPanel while a feature thread works on a task", () => {
  const panel = (id: string, threads: ReturnType<typeof feat>[]) =>
    progressPanel({ id, title: "T", kind: "task", stage: "in_build" }, "building", threads).thread?.id;
  it("shows the thread on both the task and its feature, preferring a thread bound to the item right now", () => {
    const onTask = feat({ boundItem: TASK, status: "needs-you" });
    assert.equal(panel(TASK, [onTask]), "t1");
    assert.equal(panel(F, [onTask]), "t1");
    assert.equal(panel(F, [onTask, feat({ id: "t2", wolf: "w2" })]), "t2");
  });
});

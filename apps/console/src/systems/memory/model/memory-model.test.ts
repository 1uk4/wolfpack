import assert from "node:assert/strict";
import { test } from "node:test";
import { recordText, keyNoteShown, actionsHiddenBy, memoryActionsHidden, contextReading, denCount, feedOf, poolReading, stuckNote } from "./";

test("BUG-09: a status with no pool says so instead of a bare dash with no bar", () => {
  assert.deepEqual(poolReading(null), { text: "No pool reading yet", fill: null });
});

test("BUG-09: a known pool shows tokens against the threshold and a bar", () => {
  const r = poolReading({ count: 22, tokens: 8600, consolidateAtTokens: 40000, poolTarget: 10000, trigger: "hybrid" });
  assert.equal(r.text, "8.6k of 40k · consolidates when full");
  assert.equal(r.fill, 0.215);
});

test("BUG-07: the Den count comes from the tree's untagged pending, not the pool total", () => {
  const tree = { features: [], other: [], den: { pending: 4 } };
  assert.equal(denCount(tree, { count: 22 }), 4);
  assert.equal(denCount(null, { count: 22 }), null);
});

test("ME-04.6: actions are hidden only when every machine that answered has no chat key set", () => {
  assert.equal(actionsHiddenBy([{ keys: [{ name: "anthropic", set: false }] }]), true);
  assert.equal(actionsHiddenBy([{ keys: [{ name: "anthropic", set: false }] }, { keys: [{ name: "anthropic", set: true }] }]), false);
  assert.equal(actionsHiddenBy([{ keys: [{ name: "anthropic", set: false }], subscription: true }]), false);
  assert.equal(actionsHiddenBy([]), false);
  assert.equal(actionsHiddenBy(null), false);
});

test("ME-04.4: the feed is newest first, capped at 100, headed for a Record or the pool", () => {
  const pool = Array.from({ length: 120 }, (_, i) => ({
    id: `o${i}`,
    timestamp: `2026-11-01T10:${String(i % 60).padStart(2, "0")}:00Z`,
    recordedAt: `2026-11-0${1 + Math.floor(i / 60)}T10:${String(i % 60).padStart(2, "0")}:00Z`,
    content: `n${i}`,
    ...(i === 119 ? { work: "w1" } : {}),
  }));
  const feed = feedOf(pool, { w1: "Fix it" });
  assert.equal(feed.length, 100);
  assert.deepEqual([feed[0]?.key, feed[0]?.destination, feed[1]?.destination], ["o119", "Record of Fix it", "pool"]);
});

test("ME-01.4: a refusal that names an assignee reads not allowed", () => {
  assert.equal(
    stuckNote({ stuck: 2, message: "assigned to alpha; only alpha or the owner can change it" }),
    "Saves stuck for 2 groups: not allowed: assigned to alpha",
  );
  assert.equal(
    stuckNote({ stuck: 2, message: "only the assigned wolf or the owner can ask for this" }),
    "Saves stuck for 2 groups: only the assigned wolf or the owner can ask for this",
  );
  assert.equal(stuckNote({ stuck: 1 }), "Saves stuck for 1 group");
});

test("ME-01.1: the Context row reads tokens against the window and the compactions", () => {
  const r = contextReading({ tokens: 312000, window: 1000000, startAt: 300000, compactions: { count: 0 } });
  assert.deepEqual([r.label, r.fill, r.due, r.detail], ["312k / 1M", 0.312, true, null]);
});

test("a Record line shows no HTML comment, such as a src marker", () => {
  assert.equal(recordText("Decided X <!-- src:124c62ade9 -->\nNext <!--\nmulti\n--> line"), "Decided X \nNext  line");
});

test("an unterminated HTML comment is kept as text, not swallowed", () => {
  assert.equal(recordText("Keep <!-- never closed"), "Keep <!-- never closed");
});

test("the add-a-key hint hides while the pool has a reading", () => {
  const pool = { count: 22, tokens: 10100, consolidateAtTokens: 40000, poolTarget: 10000, trigger: "hybrid" } as const;
  assert.equal(keyNoteShown(true, pool), false);
  assert.equal(keyNoteShown(true, null), true);
  assert.equal(keyNoteShown(false, null), false);
});

test("Consolidate and Promote stay visible while the pool has a reading, even with no chat key (a subscription wolf)", () => {
  const noKey = [{ keys: [{ name: "anthropic", set: false }] }];
  const pool = { count: 22, tokens: 10100, consolidateAtTokens: 40000, poolTarget: 10000, trigger: "hybrid" } as const;
  assert.equal(memoryActionsHidden(noKey, pool), false);
  assert.equal(memoryActionsHidden(noKey, null), true);
  assert.equal(memoryActionsHidden([], null), false);
});

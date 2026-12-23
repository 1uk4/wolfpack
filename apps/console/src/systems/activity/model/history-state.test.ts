/** The history list state: a filter change resets, Load more appends the next page without losing rows, a failure keeps what is shown. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { initialHistory, reduceHistory, type HistoryRow } from "./history-state.ts";

const row = (id: string): HistoryRow => ({ id, source: "activity", ts: 1, verb: "shipped" }) as HistoryRow;

describe("history state", () => {
  it("loads a first page, then appends the next page through nextCursor without resetting", () => {
    let s = reduceHistory(initialHistory, { type: "load" });
    assert.equal(s.status, "loading");
    s = reduceHistory(s, { type: "loaded", rows: [row("a"), row("b")], nextCursor: "c1" });
    assert.deepEqual([s.status, s.rows.map((r) => r.id), s.nextCursor], ["ready", ["a", "b"], "c1"]);
    s = reduceHistory(s, { type: "more" });
    assert.equal(s.rows.length, 2); // still shown while the next page loads
    s = reduceHistory(s, { type: "appended", rows: [row("c")], nextCursor: undefined });
    assert.deepEqual([s.status, s.rows.map((r) => r.id), s.nextCursor], ["ready", ["a", "b", "c"], undefined]);
  });
  it("a new load clears the rows; an error on Load more keeps them and offers retry", () => {
    let s = reduceHistory(reduceHistory(initialHistory, { type: "loaded", rows: [row("a")], nextCursor: "c1" }), { type: "more" });
    s = reduceHistory(s, { type: "failed", message: "boom" });
    assert.deepEqual([s.status, s.rows.length, s.message, s.nextCursor], ["error", 1, "boom", "c1"]);
    s = reduceHistory(s, { type: "load" });
    assert.deepEqual([s.status, s.rows.length, s.message], ["loading", 0, undefined]);
  });
  it("a hub that refuses or does not have the route is an empty list, not an error", () => {
    const s = reduceHistory(initialHistory, { type: "empty" });
    assert.deepEqual([s.status, s.rows.length, s.message], ["ready", 0, undefined]);
  });
});

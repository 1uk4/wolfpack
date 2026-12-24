/** Seam: appendHistory, the browser-only 30-minute load history. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { appendHistory, appendLive, HISTORY_MAX } from "./load-history.ts";
import type { LoadMachine } from "./pack-load.ts";

const m = (id: string, at: number, loadPct: number, online = true): LoadMachine => ({
  id,
  name: id,
  online,
  at,
  loadPct,
  heat: "ok",
  diskHeat: "ok",
  wolves: [],
});

describe("appendHistory", () => {
  it("adds one point per new report and ignores a repeat of the same report", () => {
    let h = appendHistory({}, [m("a", 100, 40)]);
    h = appendHistory(h, [m("a", 100, 40)]);
    h = appendHistory(h, [m("a", 130, 55)]);
    assert.deepEqual(h, {
      a: [
        { at: 100, pct: 40 },
        { at: 130, pct: 55 },
      ],
    });
  });
  it("keeps the newest 60 points", () => {
    let h = {};
    for (let i = 0; i < 65; i++) h = appendHistory(h, [m("a", i, i)]);
    const a = (h as Record<string, { at: number }[]>).a!;
    assert.equal(HISTORY_MAX, 60);
    assert.equal(a.length, 60);
    assert.equal(a[0]!.at, 5);
  });
  it("drops a machine that disappears and adds nothing for an offline one", () => {
    const h = appendHistory({}, [m("a", 1, 10), m("b", 1, 20)]);
    const n = appendHistory(h, [m("b", 2, 30, false)]);
    assert.deepEqual(n, { b: [{ at: 1, pct: 20 }] });
  });
});

describe("appendLive", () => {
  it("adds a live point, keeps the cap and skips a point that is not newer", () => {
    let h = appendHistory({}, [m("a", 30_000, 10)]);
    h = appendLive(h, "a", { at: 31_000, pct: 55 });
    assert.deepEqual(h["a"], [{ at: 30_000, pct: 10 }, { at: 31_000, pct: 55 }]);
    assert.equal(appendLive(h, "a", { at: 31_000, pct: 99 }), h);
    assert.equal(appendLive(h, "a", { at: 20_000, pct: 99 }), h);
    for (let i = 0; i < HISTORY_MAX + 5; i++) h = appendLive(h, "a", { at: 40_000 + i * 1000, pct: i });
    assert.equal(h["a"]!.length, HISTORY_MAX);
    assert.equal(h["a"]![HISTORY_MAX - 1]!.pct, HISTORY_MAX + 4);
  });
});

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
  it("never doubles or reorders a polled point that lands among live points", () => {
    let h = appendLive({}, "a", { at: 100, pct: 10, live: true });
    h = appendLive(h, "a", { at: 101, pct: 11, live: true });
    h = appendHistory(h, [m("a", 101, 11)]); // same report time as a live point: no duplicate
    h = appendHistory(h, [m("a", 100.5, 50)]); // older than the last live point: placed in order
    assert.deepEqual(
      h.a!.map((p) => p.at),
      [100, 100.5, 101],
    );
  });
  it("keeps the last 30 minutes, so live points do not wipe the 30 s history", () => {
    let h = {};
    for (let i = 0; i < 65; i++) h = appendHistory(h, [m("a", i * 30_000, i)]);
    const a = (h as Record<string, { at: number }[]>).a!;
    assert.equal(a.length, 61);
    assert.equal(a[0]!.at, 4 * 30_000);
  });
  it("drops a machine that disappears and adds nothing for an offline one", () => {
    const h = appendHistory({}, [m("a", 1, 10), m("b", 1, 20)]);
    const n = appendHistory(h, [m("b", 2, 30, false)]);
    assert.deepEqual(n, { b: [{ at: 1, pct: 20 }] });
  });
});

describe("appendLive", () => {
  it("adds a live point, keeps the 300-point cap and skips a point that is not newer", () => {
    let h = appendHistory({}, [m("a", 30_000, 10)]);
    h = appendLive(h, "a", { at: 31_000, pct: 55 });
    assert.deepEqual(h["a"], [
      { at: 30_000, pct: 10 },
      { at: 31_000, pct: 55 },
    ]);
    assert.equal(appendLive(h, "a", { at: 31_000, pct: 99 }), h);
    assert.equal(appendLive(h, "a", { at: 20_000, pct: 99 }), h);
    for (let i = 0; i < 305; i++) h = appendLive(h, "a", { at: 40_000 + i * 1000, pct: i });
    assert.equal(h["a"]!.length, 300);
    assert.equal(h["a"]![299]!.pct, 304);
  });
});

describe("live points and sessionStorage", () => {
  it("never writes a live point to sessionStorage", async () => {
    const store = new Map<string, string>();
    Object.assign(globalThis, {
      window: {
        location: { origin: "http://x" },
        sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) },
      },
    });
    const { recordHistory, recordLive, resetHistoryForTests } = await import("./load-history.ts");
    resetHistoryForTests();
    recordLive("a", { at: 1000, pct: 5 });
    recordHistory([m("a", 2000, 40)], 2000);
    const saved = JSON.parse([...store.values()][0]!);
    assert.deepEqual(saved, { a: [{ at: 2000, pct: 40 }] });
    resetHistoryForTests();
    delete (globalThis as { window?: unknown }).window;
  });
});

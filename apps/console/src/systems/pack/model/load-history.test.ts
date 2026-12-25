/** Seam: appendHistory, the browser-only 30-minute load history. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { appendHistory, appendLive, newerPoint } from "./load-history.ts";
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
        { at: 100, cpuPct: 40 },
        { at: 130, cpuPct: 55 },
      ],
    });
  });
  it("never doubles or reorders a polled point that lands among live points", () => {
    let h = appendLive({}, "a", { at: 100, cpuPct: 10, memPct: 1, live: true });
    h = appendLive(h, "a", { at: 101, cpuPct: 11, memPct: 1, live: true });
    h = appendHistory(h, [m("a", 101, 11)]); // same report time as a live point: no duplicate
    h = appendHistory(h, [m("a", 100.5, 50)]); // older than the last live point: placed in order
    assert.deepEqual(
      h.a!.map((p) => p.at),
      [100, 100.5, 101],
    );
  });
  it("keeps the last 5 minutes", () => {
    let h = {};
    for (let i = 0; i < 65; i++) h = appendHistory(h, [m("a", i * 30_000, i)]);
    const a = (h as Record<string, { at: number }[]>).a!;
    assert.equal(a.length, 11);
    assert.equal(a[0]!.at, 54 * 30_000);
  });
  it("drops a machine that disappears and adds nothing for an offline one", () => {
    const h = appendHistory({}, [m("a", 1, 10), m("b", 1, 20)]);
    const n = appendHistory(h, [m("b", 2, 30, false)]);
    assert.deepEqual(n, { b: [{ at: 1, cpuPct: 20 }] });
  });
});

describe("appendLive", () => {
  it("adds a live point, keeps the 300-point cap and skips a point that is not newer", () => {
    let h = appendHistory({}, [m("a", 30_000, 10)]);
    h = appendLive(h, "a", { at: 31_000, cpuPct: 55, memPct: 70 });
    assert.deepEqual(h["a"], [
      { at: 30_000, cpuPct: 10 },
      { at: 31_000, cpuPct: 55, memPct: 70 },
    ]);
    assert.equal(appendLive(h, "a", { at: 31_000, cpuPct: 99, memPct: 1 }), h);
    assert.equal(appendLive(h, "a", { at: 20_000, cpuPct: 99, memPct: 1 }), h);
    for (let i = 0; i < 305; i++) h = appendLive(h, "a", { at: 40_000 + i * 1000, cpuPct: i, memPct: 1 });
    assert.equal(h["a"]!.length, 300);
    assert.equal(h["a"]![299]!.cpuPct, 304);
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
    recordLive("a", { at: 1000, cpuPct: 5, memPct: 6 });
    recordHistory([m("a", 2000, 40)], 2000);
    const saved = JSON.parse([...store.values()][0]!);
    assert.deepEqual(saved, { a: [{ at: 2000, cpuPct: 40 }] });
    resetHistoryForTests();
    delete (globalThis as { window?: unknown }).window;
  });
});

describe("newerPoint", () => {
  it("uses the stream point only when newer than the poll report", () => {
    const pts = [{ at: 5, cpuPct: 1, memPct: 2 }];
    assert.equal(newerPoint(pts, 5), undefined);
    assert.equal(newerPoint(pts, undefined)?.memPct, 2);
    assert.equal(newerPoint(undefined, 1), undefined);
    assert.deepEqual(newerPoint([{ at: 6, cpuPct: 1, memPct: 2 }], 5), { at: 6, cpuPct: 1, memPct: 2 });
  });
});

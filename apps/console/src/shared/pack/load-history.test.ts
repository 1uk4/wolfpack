import assert from "node:assert/strict";
import { after, beforeEach, describe, it } from "node:test";
import {
  appendHistory,
  appendLive,
  getHistory,
  mergeReadings,
  newerPoint,
  recordHistory,
  recordLive,
  resetHistoryForTests,
  type PolledMachine,
} from "./load-history.ts";

const m = (id: string, at: number, loadPct: number, online = true): PolledMachine => ({ id, online, at, loadPct });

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
  it("adds no 30 s average beside live points, and places an older report in order", () => {
    let h = appendLive({}, "a", { at: 100_000, cpuPct: 10, memPct: 1, live: true });
    h = appendLive(h, "a", { at: 101_000, cpuPct: 11, memPct: 1, live: true });
    h = appendHistory(h, [m("a", 101_000, 11)]);
    h = appendHistory(h, [m("a", 100_500, 50)]);
    h = appendHistory(h, [m("a", 40_000, 50)]);
    assert.deepEqual(
      h.a!.map((p) => p.at),
      [40_000, 100_000, 101_000],
    );
  });
  it("keeps the last 3 minutes", () => {
    let h = {};
    for (let i = 0; i < 65; i++) h = appendHistory(h, [m("a", i * 30_000, i)]);
    const a = (h as Record<string, { at: number }[]>).a!;
    assert.equal(a.length, 7);
    assert.equal(a[0]!.at, 58 * 30_000);
  });
  it("drops a machine that disappears and adds nothing for an offline one", () => {
    const h = appendHistory({}, [m("a", 1, 10), m("b", 1, 20)]);
    const n = appendHistory(h, [m("b", 2, 30, false)]);
    assert.deepEqual(n, { b: [{ at: 1, cpuPct: 20 }] });
  });
});

describe("appendLive", () => {
  it("adds a live point, keeps the 180-point cap and skips a point that is not newer", () => {
    let h = appendHistory({}, [m("a", 30_000, 10)]);
    h = appendLive(h, "a", { at: 31_000, cpuPct: 55, memPct: 70 });
    assert.deepEqual(h["a"], [
      { at: 30_000, cpuPct: 10 },
      { at: 31_000, cpuPct: 55, memPct: 70 },
    ]);
    assert.equal(appendLive(h, "a", { at: 31_000, cpuPct: 99, memPct: 1 }), h);
    assert.equal(appendLive(h, "a", { at: 20_000, cpuPct: 99, memPct: 1 }), h);
    for (let i = 0; i < 185; i++) h = appendLive(h, "a", { at: 40_000 + i * 1000, cpuPct: i, memPct: 1 });
    assert.equal(h["a"]!.length, 180);
    assert.equal(h["a"]![179]!.cpuPct, 184);
  });
});

const store = new Map<string, string>();
const storage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
};
const KEY = "wolfpack:pack-load-history:http://x";
const withStorage = (sessionStorage: object) => {
  Object.assign(globalThis, { window: { location: { origin: "http://x" }, sessionStorage } });
  resetHistoryForTests();
};

describe("history and sessionStorage", () => {
  beforeEach(() => {
    store.clear();
    withStorage(storage);
  });
  after(() => {
    resetHistoryForTests();
    delete (globalThis as { window?: unknown }).window;
  });

  it("never writes a live point to sessionStorage", () => {
    recordLive("a", { at: 1000, cpuPct: 5, memPct: 6 });
    recordHistory([m("a", 60_000, 40)], 60_000);
    assert.deepEqual(JSON.parse(store.get(KEY)!), { a: [{ at: 60_000, cpuPct: 40 }] });
  });

  it("restores the polled points after a reload", () => {
    recordHistory([m("a", 30_000, 40)], 30_000);
    recordHistory([m("a", 60_000, 50)], 60_000);
    resetHistoryForTests();
    assert.deepEqual(getHistory(), {
      a: [
        { at: 30_000, cpuPct: 40 },
        { at: 60_000, cpuPct: 50 },
      ],
    });
  });

  it("drops stored points older than 3 minutes at the next write", () => {
    store.set(
      KEY,
      JSON.stringify({
        a: [
          { at: 100_000, cpuPct: 1 },
          { at: 500_000, cpuPct: 2 },
        ],
        b: [{ at: 100_000, cpuPct: 3 }],
      }),
    );
    recordHistory([m("a", 560_000, 4), m("b", 1, 5, false)], 560_000);
    assert.deepEqual(getHistory(), {
      a: [
        { at: 500_000, cpuPct: 2 },
        { at: 560_000, cpuPct: 4 },
      ],
      b: [],
    });
  });

  it("starts empty when the stored history is malformed or in the old {at, pct} shape", () => {
    for (const raw of ["not json", JSON.stringify({ a: [{ at: "x", cpuPct: 1 }] }), JSON.stringify({ a: [{ at: 1000, pct: 40 }] })]) {
      store.set(KEY, raw);
      resetHistoryForTests();
      assert.deepEqual(getHistory(), {}, raw);
    }
  });

  it("keeps the history in memory when sessionStorage throws", () => {
    const boom = () => {
      throw new Error("denied");
    };
    withStorage({ getItem: boom, setItem: boom });
    recordHistory([m("a", 30_000, 40)], 30_000);
    recordHistory([m("a", 60_000, 50)], 60_000);
    assert.deepEqual(
      getHistory().a!.map((p) => p.cpuPct),
      [40, 50],
    );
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

describe("mergeReadings", () => {
  it("replaces the same span with the hub's readings, keeps newer ones and gaps, and a later poll adds no average", () => {
    const h = mergeReadings(
      {
        a: [
          { at: 100_000, cpuPct: 1, live: true },
          { at: 110_000, cpuPct: 2, live: true },
        ],
      },
      "a",
      [
        { at: 60_000, cpuPct: 3 },
        { at: 99_900, cpuPct: 4, memPct: 5 },
      ],
    );
    assert.deepEqual(
      h["a"]!.map((p) => [p.at, p.cpuPct]),
      [
        [60_000, 3],
        [99_900, 4],
        [110_000, 2],
      ],
    );
    assert.equal(appendHistory(h, [m("a", 120_000, 40)])["a"]!.length, 3);
  });
});

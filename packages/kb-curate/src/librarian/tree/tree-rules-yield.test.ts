import { describe, it, expect } from "vitest";
import { chooseSplit, chooseSplitAsync, DEFAULT_RULES } from "./tree-rules.js";

/**
 * Counts how often the event loop got control back while `work` ran (a setImmediate chain: one tick per turn of the loop).
 * A single worst-gap reading is a wall-clock outlier on a loaded runner (a descheduled process looks like a long block);
 * the mean slice (total time / turns the loop got) only drops below the bound when the work really yields regularly.
 */
async function loopTurns<T>(work: () => Promise<T> | T): Promise<{ turns: number; ms: number; value: T }> {
  let turns = 0;
  let stop = false;
  const probe = () => {
    turns++;
    if (!stop) setImmediate(probe);
  };
  setImmediate(probe);
  const t0 = performance.now();
  const value = await work();
  const ms = performance.now() - t0;
  stop = true;
  return { turns, ms, value };
}

function clusters(n: number, k: number, dim: number): number[][] {
  let seed = 11;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32 - 0.5;
  const centres = Array.from({ length: k }, () => Array.from({ length: dim }, () => rnd() * 4));
  return Array.from({ length: n }, (_, i) => centres[i % k].map((c) => c + rnd()));
}

describe("chooseSplitAsync", () => {
  const X = clusters(90, 4, 48);
  const ids = X.map((_, i) => `e${i}`);

  it("gives the same decision as chooseSplit while yielding to the loop in short slices", async () => {
    const { turns, ms, value } = await loopTurns(() => chooseSplitAsync(X, ids, DEFAULT_RULES, { ignoreSize: true }));
    expect(ms).toBeGreaterThan(300); // big enough to matter
    expect(ms / turns).toBeLessThan(50); // mean slice between yields; 15 ms budget, so wide margin
    expect(value).toEqual(chooseSplit(X, ids, DEFAULT_RULES, { ignoreSize: true }));
  }, 120_000);
});

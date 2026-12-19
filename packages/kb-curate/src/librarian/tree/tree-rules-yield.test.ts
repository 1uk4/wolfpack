import { describe, it, expect } from "vitest";
import { chooseSplit, chooseSplitAsync, DEFAULT_RULES } from "./tree-rules.js";

/** Max gap between ticks of a 1 ms timer chain while `work` runs (the event-loop lag a console stream feels). */
async function maxLoopGap<T>(work: () => Promise<T> | T): Promise<{ gap: number; ms: number; value: T }> {
  let last = performance.now();
  let gap = 0;
  let stop = false;
  const probe = () => { const t = performance.now(); gap = Math.max(gap, t - last); last = t; if (!stop) setTimeout(probe, 1); };
  setTimeout(probe, 1);
  await new Promise((r) => setTimeout(r, 5));
  const t0 = performance.now();
  const value = await work();
  const ms = performance.now() - t0;
  stop = true;
  gap = Math.max(gap, performance.now() - last);
  return { gap, ms, value };
}

function clusters(n: number, k: number, dim: number): number[][] {
  let seed = 11;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32) - 0.5;
  const centres = Array.from({ length: k }, () => Array.from({ length: dim }, () => rnd() * 4));
  return Array.from({ length: n }, (_, i) => centres[i % k].map((c) => c + rnd()));
}

describe("chooseSplitAsync", () => {
  const X = clusters(90, 4, 48);
  const ids = X.map((_, i) => `e${i}`);

  it("gives the same decision as chooseSplit while the loop never lags past 50 ms", async () => {
    const { gap, ms, value } = await maxLoopGap(() => chooseSplitAsync(X, ids, DEFAULT_RULES, { ignoreSize: true }));
    expect(ms).toBeGreaterThan(300); // big enough to matter
    expect(gap).toBeLessThan(50);
    expect(value).toEqual(chooseSplit(X, ids, DEFAULT_RULES, { ignoreSize: true }));
  }, 120_000);
});

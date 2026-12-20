import { describe, it, expect } from "vitest";
import type { Section } from "@wolfpack/kb-core/knowledge";
import { findOverlapsAsync } from "./overlap.js";

/** Max gap between two ticks of a 1 ms timer chain while `work` runs: the event-loop lag a console stream would feel. */
async function maxLoopGap<T>(work: () => Promise<T>): Promise<{ gap: number; ms: number; value: T }> {
  let last = performance.now();
  let gap = 0;
  let stop = false;
  const probe = () => {
    const t = performance.now();
    gap = Math.max(gap, t - last);
    last = t;
    if (!stop) setTimeout(probe, 1);
  };
  setTimeout(probe, 1);
  const t0 = performance.now();
  const value = await work();
  const ms = performance.now() - t0;
  stop = true;
  gap = Math.max(gap, performance.now() - last);
  return { gap, ms, value };
}

const section = (id: string, entryIds: string[]) =>
  ({ id, domain: "d", parent: null, depth: 0, label: id, title: id, centroid: [], memberCount: entryIds.length, childIds: [], entryIds, summary: "s", summaryHash: "h", dirty: false, memberCountAtLastLabel: 0, created: "2026-10-01", updated: "2026-10-01" }) as unknown as Section;

describe("findOverlapsAsync", () => {
  it("keeps the event loop responsive (gap under 50 ms) through a scan that takes far longer", async () => {
    const S = 260, M = 24, D = 192;
    let seed = 7;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32) - 0.5;
    const vectors = new Map<string, number[]>();
    const membership = new Map<string, string>();
    const sections: Section[] = [];
    for (let s = 0; s < S; s++) {
      const ids: string[] = [];
      for (let m = 0; m < M; m++) {
        const id = `e${s}-${m}`;
        vectors.set(id, Array.from({ length: D }, rnd));
        membership.set(id, `s${String(s).padStart(3, "0")}`);
        ids.push(id);
      }
      sections.push(section(`s${String(s).padStart(3, "0")}`, ids));
    }
    const { gap, ms } = await maxLoopGap(() => findOverlapsAsync({ sections: sections as never, vectors, membership }));
    expect(ms).toBeGreaterThan(300); // the input is big enough to matter
    expect(gap).toBeLessThan(50);
  }, 60_000);
});

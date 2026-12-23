import { describe, it, expect } from "vitest";
import type { Section } from "@wolfpack/kb-core/knowledge";
import { findOverlapsAsync } from "./overlap.js";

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

const section = (id: string, entryIds: string[]) =>
  ({
    id,
    domain: "d",
    parent: null,
    depth: 0,
    label: id,
    title: id,
    centroid: [],
    memberCount: entryIds.length,
    childIds: [],
    entryIds,
    summary: "s",
    summaryHash: "h",
    dirty: false,
    memberCountAtLastLabel: 0,
    created: "2026-10-01",
    updated: "2026-10-01",
  }) as unknown as Section;

describe("findOverlapsAsync", () => {
  it("keeps the event loop responsive (short mean slice between yields) through a scan that takes far longer", async () => {
    const S = 260,
      M = 24,
      D = 192;
    let seed = 7;
    const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32 - 0.5;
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
    const { turns, ms } = await loopTurns(() => findOverlapsAsync({ sections: sections as never, vectors, membership }));
    expect(ms).toBeGreaterThan(300); // the input is big enough to matter
    expect(ms / turns).toBeLessThan(50); // mean slice between yields; 15 ms budget, so wide margin
  }, 60_000);
});

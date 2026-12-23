import { describe, it, expect } from "vitest";
import type { KbEvent } from "@wolfpack/kb-store/shared";
import { buildActivityIndex } from "./activity.js";

type Outcome = "create" | "merge" | "unchanged" | "reject" | "parked" | "unclassified";
const ACCEPTS: Record<string, Outcome[]> = { create: ["create"], merge: ["merge", "unchanged"], supersede: ["merge", "create"] };

/** The quadratic attribution as it was before the linear rewrite (the oracle). Returns write-event id -> "from|denTopicId". */
function oracle(events: KbEvent[]): Map<string, string | undefined> {
  const decsOfEntry = new Map<string, Array<{ idx: number; e: Extract<KbEvent, { t: "decision" }> }>>();
  const marks = new Map<string, number[]>();
  const contributions: Array<{ idx: number; from: string }> = [];
  const writeIdx: number[] = [];
  const dropped = new Set<number>();
  let boundaries = 0;
  const lastWrite = new Map<string, { idx: number; action: string; boundaries: number }>();
  events.forEach((e, idx) => {
    if (e.t === "contribution") {
      boundaries++;
      contributions.push({ idx, from: e.from });
    } else if (e.t === "decision") {
      boundaries++;
      if (e.entryId) decsOfEntry.set(e.entryId, [...(decsOfEntry.get(e.entryId) ?? []), { idx, e }]);
    } else if (e.t === "entry_written" || e.t === "entry_retired") {
      const action = e.t === "entry_retired" ? "retire" : e.action;
      const prev = lastWrite.get(e.entryId);
      if (action !== "retire" && prev && prev.action === action && prev.boundaries === boundaries) dropped.add(prev.idx);
      lastWrite.set(e.entryId, { idx, action, boundaries });
      writeIdx.push(idx);
      marks.set(e.entryId, [...(marks.get(e.entryId) ?? []), idx]);
    }
  });
  const out = new Map<string, string | undefined>();
  events.forEach((e, idx) => {
    if (e.t !== "entry_written" || dropped.has(idx)) return;
    const decs = decsOfEntry.get(e.entryId) ?? [];
    const next = (marks.get(e.entryId) ?? []).find((m) => m > idx && !dropped.has(m)) ?? Infinity;
    const ok = (o: Outcome) => ACCEPTS[e.action].includes(o);
    const after = decs.find((x) => x.idx >= idx && x.idx < next && ok(x.e.outcome as Outcome));
    let dec = after?.e;
    if (!after) {
      const live = writeIdx.filter((m) => !dropped.has(m));
      const nextAny = live.find((m) => m > idx) ?? Infinity;
      const prevAny = [...live].reverse().find((m) => m < idx) ?? -1;
      const adj = contributions.find((c) => c.idx > idx && c.idx < nextAny) ?? [...contributions].reverse().find((c) => c.idx < idx && c.idx > prevAny);
      if (adj) {
        const before = decs.filter((x) => x.idx < idx && x.e.from === adj.from);
        dec = [...before].reverse().find((x) => ok(x.e.outcome as Outcome))?.e ?? before[before.length - 1]?.e;
      }
    }
    out.set(e.id, dec ? `${dec.from}|${dec.denTopicId}` : undefined);
  });
  return out;
}

/** Deterministic varied ledger: interleaved wolves, repeated writes, retires, folded duplicates, decisions before and after writes. */
export function variedLedger(size: number): KbEvent[] {
  let seed = 12345;
  const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed % n);
  const outcomes: Outcome[] = ["create", "merge", "unchanged", "reject", "parked", "unclassified"];
  const evs: KbEvent[] = [];
  const t = (i: number) => new Date(Date.UTC(2026, 10, 1) + (i >> 1) * 1000).toISOString(); // pairs of events share a timestamp
  const entries = Math.max(5, Math.floor(size / 8));
  for (let i = 0; i < size; i++) {
    const id = `e${String(i).padStart(7, "0")}`;
    const entryId = `kb-${rnd(entries)}`;
    const from = `w${rnd(4)}`;
    switch (rnd(7)) {
      case 0:
        evs.push({ t: "contribution", id, at: t(i), from, denTopicId: `d${i}`, hash: `h${i}`, prevHash: null } as KbEvent);
        break;
      case 1:
      case 2:
        evs.push({
          t: "decision",
          id,
          at: t(i),
          from,
          denTopicId: `d${rnd(50)}`,
          hash: `h${rnd(50)}`,
          outcome: outcomes[rnd(6)],
          ...(rnd(5) ? { entryId } : {}),
        } as KbEvent);
        break;
      case 3:
      case 4:
        evs.push({ t: "entry_written", id, at: t(i), entryId, canonicalId: entryId, action: (["create", "merge", "supersede"] as const)[rnd(3)] } as KbEvent);
        break;
      case 5:
        evs.push({ t: "entry_retired", id, at: t(i), entryId } as KbEvent);
        break;
      default:
        evs.push({ t: "entry_placed", id, at: t(i), entryId, sectionId: "s1" } as KbEvent);
    }
  }
  return evs;
}

/** Hand-built: a write with no later decision, a superseded write, a retire, then an entry written again. */
const edge = (): KbEvent[] => {
  const at = "2026-11-01T00:00:00.000Z"; // every event shares one timestamp
  const e = (x: Record<string, unknown>, i: number) => ({ id: `x${i}`, at, ...x }) as KbEvent;
  return [
    e({ t: "contribution", from: "wA", denTopicId: "d1", hash: "h1", prevHash: null }, 0),
    e({ t: "entry_written", entryId: "kb-a", canonicalId: "kb-a", action: "create" }, 1), // decision follows
    e({ t: "decision", from: "wA", denTopicId: "d1", hash: "h1", outcome: "create", entryId: "kb-a" }, 2),
    e({ t: "entry_written", entryId: "kb-b", canonicalId: "kb-b", action: "create" }, 3), // no decision ever
    e({ t: "contribution", from: "wB", denTopicId: "d2", hash: "h2", prevHash: null }, 4),
    e({ t: "entry_written", entryId: "kb-a", canonicalId: "kb-a", action: "supersede" }, 5), // supersedes kb-a's first write
    e({ t: "decision", from: "wB", denTopicId: "d2", hash: "h2", outcome: "merge", entryId: "kb-a" }, 6),
    e({ t: "entry_retired", entryId: "kb-a" }, 7),
    e({ t: "entry_written", entryId: "kb-a", canonicalId: "kb-a", action: "create" }, 8), // written again after retire
  ];
};

describe("buildActivityIndex attribution", () => {
  it("matches the original on a hand-built ledger (equal timestamps, superseded, retired, undecided writes)", () => {
    const evs = edge();
    const want = oracle(evs);
    const got = new Map(
      buildActivityIndex(evs)
        .changes.filter((c) => want.has(c.id))
        .map((c) => [c.id, c.from ? `${c.from}|${c.denTopicId}` : undefined]),
    );
    expect(Object.fromEntries(got)).toEqual(Object.fromEntries(want));
    expect(want.get("x3")).toBeUndefined();
  });

  it("credits every change to the same wolf and topic as the quadratic original", () => {
    for (const size of [40, 400, 3000]) {
      const evs = variedLedger(size);
      const want = oracle(evs);
      const got = new Map(
        buildActivityIndex(evs)
          .changes.filter((c) => want.has(c.id))
          .map((c) => [c.id, c.from ? `${c.from}|${c.denTopicId}` : undefined]),
      );
      expect(got.size).toBe(want.size);
      expect(Object.fromEntries(got)).toEqual(Object.fromEntries(want));
      expect([...want.values()].some((v) => v !== undefined)).toBe(true);
    }
  });
});

describe("buildActivityIndex cost", () => {
  it("stays roughly linear: 2x events takes under 3x time (50k ledger)", () => {
    const small = variedLedger(25_000);
    const big = variedLedger(50_000);
    buildActivityIndex(variedLedger(2000)); // warm up
    const time = (e: KbEvent[]) => {
      const s = performance.now();
      buildActivityIndex(e);
      return performance.now() - s;
    };
    // Interleave the sizes and take each one's best of 5: a loaded runner only ever adds time, so the minimum is the
    // least-disturbed run. A quadratic scan would give ~4x; the 3x bound separates it from linear. No absolute ms bound
    // (wall-clock on a shared runner says nothing about the algorithm).
    let a = Infinity,
      b = Infinity;
    for (let i = 0; i < 5; i++) {
      a = Math.min(a, time(small));
      b = Math.min(b, time(big));
    }
    console.log(`buildActivityIndex 25k: ${a.toFixed(0)}ms, 50k: ${b.toFixed(0)}ms`);
    expect(b).toBeLessThan(a * 3);
  });
});

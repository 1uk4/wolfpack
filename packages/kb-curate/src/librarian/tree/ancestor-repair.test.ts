/**
 * Ancestor repair (work-wolfpack-JuiR9G5): after an insert, ancestors that outgrew their last judgement are re-judged, with
 * stronger bars near the root. Seam: repairAncestors (exported); the LLM is a counting stand-in at the Partitioner boundary.
 */
import { describe, it, expect } from "vitest";
import { repairAncestors, type RebuildState } from "../rebuild/rebuild.js";
import { rng } from "./tree-rules.js";
import type { Partitioner } from "./llm-split.js";

const DIM = 24;
/** 3 topics x 5 entries, unit vectors; `sep` is how far apart the topics sit (big = clearly separate). */
function entries(sep: number, per = 5) {
  const r = rng(5);
  const out: Array<{ id: string; topic: number; vector: number[] }> = [];
  for (let c = 0; c < 3; c++)
    for (let k = 0; k < per; k++) {
      const v = Array.from({ length: DIM }, (_, d) => (d === 0 ? 3 : 0) + (d === c + 1 ? sep : 0) + (r() + r() + r() - 1.5) * 0.12);
      const n = Math.hypot(...v);
      out.push({ id: `e${c}-${k}`, topic: c, vector: v.map((x) => x / n) });
    }
  return out;
}

/** A chain of sections down to `depth`; the section at `depth` holds all `es` directly, and has one small leaf child under it. */
function stateAt(depth: number, es: ReturnType<typeof entries>) {
  const mk = (id: string, parent: string | null, d: number) =>
    ({
      id,
      domain: "wp",
      parent,
      depth: d,
      label: id,
      title: `S ${id}`,
      centroid: [],
      memberCount: 0,
      childIds: [],
      summary: "",
      summaryHash: "",
      dirty: true,
      memberCountAtLastLabel: 0,
      created: "x",
      updated: "x",
    }) as any;
  const sections = [];
  for (let d = 0; d <= depth; d++) sections.push(mk(`s${d}`, d ? `s${d - 1}` : null, d));
  sections.push(mk("leaf", `s${depth}`, depth + 1));
  const assignment = new Map(es.map((e) => [e.id, `s${depth}`] as [string, string]));
  const vec = new Map(es.map((e) => [e.id, e.vector]));
  for (const id of ["l0", "l1", "l2"]) {
    assignment.set(id, "leaf");
    vec.set(id, es[0].vector);
  }
  return { state: { sections, assignment } as RebuildState, vec, id: `s${depth}` };
}

/** A model that answers with the true topics, counting its calls. */
function counting(es: ReturnType<typeof entries>) {
  const calls = { n: 0 };
  const part: Partitioner = async ({ members }) => {
    calls.n++;
    return {
      categories: [0, 1, 2].map((c) => ({ name: `Topic ${c}`, ids: members.filter((m) => es.find((e) => e.id === m.id)?.topic === c).map((m) => m.id) })),
      doesntFit: [],
    };
  };
  return { part, calls };
}

describe("repairAncestors", () => {
  it("re-judges a parent whose subtree grew past the growth threshold, and only then", async () => {
    const es = entries(1.6);
    const { part, calls } = counting(es);
    // subtree = 15 direct + 3 in the leaf = 18. Judged at 17: grew 6% (< 25%): no call.
    const a = stateAt(2, es);
    expect(await repairAncestors(a.state, "leaf", a.vec, "wp", undefined, { partitioner: part, judged: new Map([[a.id, 17]]) })).toEqual([]);
    expect(calls.n).toBe(0);
    // Judged at 12: grew 50%: the parent's direct entries are judged and split into the three topics.
    const b = stateAt(2, es);
    const made = await repairAncestors(b.state, "leaf", b.vec, "wp", undefined, { partitioner: part, judged: new Map([[b.id, 12]]) });
    expect(calls.n).toBe(1);
    expect(made).toHaveLength(3);
    const topicOf = (sec: string) => new Set([...b.state.assignment].filter(([, s]) => s === sec).map(([e]) => e.slice(0, 2)));
    expect(made.map((m) => topicOf(m).size)).toEqual([1, 1, 1]);
  });

  it("a deep section restructures on evidence a root-level one ignores", async () => {
    const es = entries(0.2); // overlapping topics: a real but weak signal, 15 direct entries
    const deep = counting(es),
      root = counting(es);
    const d = stateAt(2, es),
      r = stateAt(0, es);
    const madeDeep = await repairAncestors(d.state, "leaf", d.vec, "wp", undefined, { partitioner: deep.part, judged: new Map([[d.id, 10]]) });
    const madeRoot = await repairAncestors(r.state, "leaf", r.vec, "wp", undefined, { partitioner: root.part, judged: new Map([[r.id, 10]]) });
    expect(madeDeep).toHaveLength(3); // depth 2 splits above 13 direct entries
    expect(madeRoot).toEqual([]); // the root needs more than 20
    expect(root.calls.n).toBe(0);
  });

  it("a clearly incoherent root-level section is still fixed", async () => {
    const es = entries(3); // three separate topics under a root holding only 15 entries
    const { part, calls } = counting(es);
    const r = stateAt(0, es);
    const made = await repairAncestors(r.state, "leaf", r.vec, "wp", undefined, { partitioner: part, judged: new Map([[r.id, 10]]) });
    expect(calls.n).toBe(1);
    expect(made).toHaveLength(3);
  });
});

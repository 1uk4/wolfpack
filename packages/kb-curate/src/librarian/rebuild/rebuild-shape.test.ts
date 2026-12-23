/**
 * Shape rules of a rebuild from the current tree: dissolve a lone empty root, fold small top-level sections under the
 * nearest big one, and refine only with a real margin.
 */
import { describe, it, expect } from "vitest";
import { planRebuild, type RebuildEntry, type RebuildState, type Namer } from "./rebuild.js";
import { DEFAULT_RULES, unit } from "../tree/tree-rules.js";
import type { Section } from "@wolfpack/kb-core/knowledge";

const rules = { ...DEFAULT_RULES, splitAbove: 100 };
const namer: Namer = async () => ({ title: "Named", summary: "s" });
const sec = (id: string, parent: string | null, depth: number, title: string): Section =>
  ({
    id,
    domain: "wp",
    parent,
    depth,
    label: id,
    title,
    centroid: [],
    memberCount: 0,
    childIds: [],
    summary: "s",
    summaryHash: "",
    dirty: false,
    memberCountAtLastLabel: 0,
    created: "2026-01-01",
    updated: "2026-01-01",
  }) as unknown as Section;

/** n entries with (roughly) the same direction `v` (tiny index-dependent wobble in the last dimension). */
function group(prefix: string, n: number, v: number[]): RebuildEntry[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `${prefix}${String(i).padStart(2, "0")}`,
    title: `${prefix} ${i}`,
    vector: unit([...v.slice(0, 5), 0.001 * (i + 1)]),
  }));
}
const plan = (entries: RebuildEntry[], sections: Section[], assign: Record<string, string>, extra: Record<string, unknown> = {}) => {
  const start: RebuildState = { sections, assignment: new Map(entries.map((e) => [e.id, assign[e.id.replace(/\d+$/, "")] ?? assign[e.id]])) };
  return planRebuild({ domain: "wp", entries, namer, start, oldSections: sections, ...extra, rules: { ...rules, ...(extra.rules as object) } });
};
const E = (i: number) => [0, 1, 2, 3, 4].map((d) => (d === i ? 1 : 0));

describe("rebuild shape rules", () => {
  it("dissolves a lone root with no direct entries: its children become roots at depth 0, and the plan reports it", async () => {
    const es = [...group("a", 12, E(0)), ...group("b", 12, E(1))];
    const secs = [sec("R", null, 0, "Root"), sec("A", "R", 1, "A"), sec("B", "R", 1, "B")];
    const p = await plan(es, secs, { a: "A", b: "B" });
    expect(p.state.sections.map((s) => [String(s.id), s.parent, s.depth]).sort()).toEqual([
      ["A", null, 0],
      ["B", null, 0],
    ]);
    expect(p.dissolved).toEqual(["R"]);
  });

  it("dissolves a lone root that holds direct entries: children go first-level, its entries land in the nearest promoted section, none lost", async () => {
    const es = [...group("a", 12, E(0)), ...group("b", 12, E(1)), ...group("r", 3, E(1))];
    const secs = [sec("R", null, 0, "Root"), sec("A", "R", 1, "A"), sec("B", "R", 1, "B")];
    const p = await plan(es, secs, { a: "A", b: "B", r: "R" });
    expect(p.state.sections.map((s) => [String(s.id), s.parent, s.depth]).sort()).toEqual([
      ["A", null, 0],
      ["B", null, 0],
    ]);
    expect(p.dissolved).toEqual(["R"]);
    expect(p.state.assignment.size).toBe(27);
    expect(["r00", "r01", "r02"].map((id) => p.state.assignment.get(id))).toEqual(["B", "B", "B"]);
  });

  it("dissolves a root left alone by the fold: a single-entry top section folds in, then the lone root goes and no entry is lost", async () => {
    const es = [...group("a", 12, E(0)), ...group("b", 12, E(1)), ...group("r", 3, E(1)), ...group("s", 1, E(0))];
    const secs = [sec("R", null, 0, "Root"), sec("A", "R", 1, "A"), sec("B", "R", 1, "B"), sec("S", null, 0, "Single")];
    const p = await plan(es, secs, { a: "A", b: "B", r: "R", s: "S" });
    expect(p.folds.map((f) => f.id)).toEqual(["S"]);
    expect(p.dissolved).toEqual(["R"]);
    expect(
      p.state.sections
        .filter((s) => s.parent === null)
        .map((s) => String(s.id))
        .sort(),
    ).toEqual(["A", "B"]);
    expect(p.state.assignment.size).toBe(28);
    const ids = new Set(p.state.sections.map((s) => String(s.id)));
    for (const sid of p.state.assignment.values()) expect(ids.has(sid)).toBe(true);
  });

  it("keeps a lone root that has entries but no child sections", async () => {
    const es = group("r", 12, E(0));
    const p = await plan(es, [sec("R", null, 0, "Root")], { r: "R" });
    expect(p.state.sections.map((s) => String(s.id))).toEqual(["R"]);
    expect(p.dissolved).toEqual([]);
  });

  it("keeps two top sections as they are", async () => {
    const es = [...group("a", 12, E(0)), ...group("b", 12, E(1))];
    const p = await plan(es, [sec("A", null, 0, "A"), sec("B", null, 0, "B")], { a: "A", b: "B" });
    expect(p.state.sections.map((s) => String(s.id)).sort()).toEqual(["A", "B"]);
    expect(p.dissolved).toEqual([]);
  });

  it("folds a small top-level section under the nearest big one when cosine reaches the floor; a far one stays", async () => {
    const near = group("n", 3, [0.9, 0, 0.1, 0, 0]);
    const far = group("f", 3, E(3));
    const es = [...group("a", 14, E(0)), ...group("b", 14, E(1)), ...near, ...far];
    const secs = [sec("A", null, 0, "A"), sec("B", null, 0, "B"), sec("N", null, 0, "Near"), sec("F", null, 0, "Far")];
    const p = await plan(es, secs, { a: "A", b: "B", n: "N", f: "F" });
    const by = (id: string) => p.state.sections.find((s) => String(s.id) === id)!;
    expect([by("N").parent, by("N").depth]).toEqual(["A", 1]);
    expect([by("F").parent, by("F").depth]).toEqual([null, 0]);
    expect(p.folds.map((f) => [f.id, f.into])).toEqual([["N", "A"]]);
    expect(p.folds[0].cos).toBeGreaterThan(0.6);
  });

  it("folds a small root under the nearest section at any depth (a child of another root), and reports its path", async () => {
    const es = [...group("a", 14, E(1)), ...group("c", 14, E(0)), ...group("n", 3, [0.9, 0, 0.1, 0, 0]), ...group("z", 12, E(4))];
    const secs = [sec("A", null, 0, "Root A"), sec("C", "A", 1, "Child C"), sec("N", null, 0, "Near"), sec("Z", null, 0, "Other")];
    const p = await plan(es, secs, { a: "A", c: "C", n: "N", z: "Z" });
    const n = p.state.sections.find((s) => String(s.id) === "N")!;
    expect([n.parent, n.depth]).toEqual(["C", 2]);
    expect(p.folds.map((f) => [f.id, f.into, f.intoPath])).toEqual([["N", "C", ["Named", "Named"]]]); // the namer renames every title; the path runs root, then target
  });

  it("skips a nearer candidate that would push the folded subtree past maxDepth and takes the next nearest", async () => {
    const es = [
      ...group("a", 12, E(1)),
      ...group("b", 12, [0.9, 0, 0.1, 0, 0]),
      ...group("c", 12, E(0)),
      ...group("d", 12, E(0)),
      ...group("n", 3, E(0)),
      ...group("z", 12, E(4)),
    ];
    const secs = [
      sec("A", null, 0, "A"),
      sec("B", "A", 1, "B"),
      sec("C", "B", 2, "C"),
      sec("D", "C", 3, "D"),
      sec("N", null, 0, "Near"),
      sec("Z", null, 0, "Other"),
    ];
    const p = await plan(es, secs, { a: "A", b: "B", c: "C", d: "D", n: "N", z: "Z" });
    const n = p.state.sections.find((s) => String(s.id) === "N")!;
    expect([n.parent, n.depth]).toEqual(["C", 3]); // D is nearest but at depth 3 a child would sit at 4 (the limit)
    expect(p.folds.map((f) => [f.id, f.into])).toEqual([["N", "C"]]);
  });

  it("proposes a refinement move at a 0.10 margin gap but not at a 0.05 gap", async () => {
    const x = (a: number, b: number) => ({ id: "x", title: "x", vector: unit([a, b, 0, 0, 0, 0]) });
    const base = [...group("p", 5, E(0)), ...group("q", 5, E(1))];
    const secs = [sec("P", null, 0, "P"), sec("Q", null, 0, "Q")];
    const assign = { p: "P", q: "Q", x: "P" };
    const r = { rules: { minTopLevel: 0 }, applyCrossMoves: true };
    const wide = await plan([...base, x(0.6, 0.8)], secs, assign, r); // own .60 vs other .80
    expect(wide.moves.map((m) => m.id)).toEqual(["x"]);
    const narrow = await plan([...base, x(0.68, 0.7332)], secs, assign, r); // gap .053: the sweep margin would move it, a rebuild does not
    expect(narrow.moves).toEqual([]);
  });
});

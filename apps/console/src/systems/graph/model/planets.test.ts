import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { layoutPositions, sanitizePositions, storedPositions } from "./graph-persistence.ts";
import { toCanvasData } from "./kb-graph-model.ts";
import type { KbGraph } from "./kb-types.ts";
import { incrementalLayout } from "./layout.ts";
import { advanceSim, beginDrag, buildSim, createSimState, endDrag, reheat } from "../views/canvas/sim-driver.ts";
import { sanitizeRenderSettings } from "./settings/schema.ts";

const SIZES = { small: 3, big: 40, mid: 12 };

const graphOf = (sizes: Record<string, number>) =>
  ({
    domains: Object.keys(sizes).map((name) => ({ name, label: name })),
    nodes: Object.entries(sizes).flatMap(([d, n]) => [
      { id: `dom:${d}`, kind: "domain", label: d, domain: d },
      { id: `sec:${d}`, kind: "section", label: d, domain: d, sectionId: d },
      ...Array.from({ length: n }, (_, i) => ({ id: `ent:${d}${i}`, kind: "entry", label: `${i}`, domain: d, sectionId: d })),
    ]),
    edges: Object.entries(sizes).flatMap(([d, n]) => [
      { source: `dom:${d}`, target: `sec:${d}`, kind: "hierarchy" },
      ...Array.from({ length: n }, (_, i) => ({ source: `sec:${d}`, target: `ent:${d}${i}`, kind: "hierarchy" })),
    ]),
  }) as unknown as KbGraph;
const graph = graphOf(SIZES);

function liveMap(sizes: Record<string, number>) {
  const data = toCanvasData(graphOf(sizes), { groupBy: "section", layoutMode: "planets" });
  const at = incrementalLayout(data.nodes, data.edges, new Map(), { clusters: data.clusters, planets: data.planets });
  const nodes = data.nodes.map((n) => ({ id: n.id, ...at.get(n.id)! }) as { id: string; x: number; y: number; fx?: number | null; fy?: number | null });
  const sim = createSimState({ onCommit: () => {}, timers: { set: () => 0, clear: () => {} } as never });
  buildSim(sim, { nodes, edges: data.edges, linkLengths: data.linkLengths, clusters: data.clusters, planets: data.planets });
  const settle = () => {
    while (advanceSim(sim));
  };
  const centres = () =>
    Object.fromEntries(
      Object.keys(sizes).map((d) => {
        const pts = nodes.filter((n) => n.id.includes(`:${d}`));
        const x = pts.reduce((s, p) => s + p.x, 0) / pts.length;
        const y = pts.reduce((s, p) => s + p.y, 0) / pts.length;
        return [d, { x, y, r: Math.max(...pts.map((p) => Math.hypot(p.x - x, p.y - y))) }];
      }),
    );
  return { nodes, sim, settle, centres };
}

function circles(layoutMode: "planets", groups?: { id: string; name: string; color: null; icon: null; domains: string[] }[]) {
  const data = toCanvasData(graph, { groupBy: "section", layoutMode, groups: groups && { groups } });
  const at = incrementalLayout(data.nodes, data.edges, new Map(), { clusters: data.clusters, planets: data.planets });
  const of = (d: string) => {
    const pts = data.nodes.filter((n) => n.id.includes(`:${d}`)).map((n) => at.get(n.id)!);
    const x = pts.reduce((s, p) => s + p.x, 0) / pts.length;
    const y = pts.reduce((s, p) => s + p.y, 0) / pts.length;
    return { x, y, r: Math.max(...pts.map((p) => Math.hypot(p.x - x, p.y - y))) };
  };
  const gap = (a: string, b: string) => Math.hypot(of(a).x - of(b).x, of(a).y - of(b).y) - of(a).r - of(b).r;
  return { data, at, of, gap };
}

describe("planets layout", () => {
  it("keeps the domains apart, with the one holding most entries nearest the origin", () => {
    const { of, gap } = circles("planets");
    for (const [a, b] of [
      ["small", "big"],
      ["small", "mid"],
      ["big", "mid"],
    ])
      assert.ok(gap(a!, b!) > 20, `${a} ${b} ${gap(a!, b!)}`);
    const far = (d: string) => Math.hypot(of(d).x, of(d).y);
    assert.ok(far("big") < far("mid") && far("big") < far("small"));
  });

  it("rests grouped domains closer than ungrouped ones", () => {
    const grouped = circles("planets", [{ id: "g", name: "g", color: null, icon: null, domains: ["small", "mid"] }]);
    assert.ok(grouped.gap("small", "mid") < circles("planets").gap("small", "mid") - 20);
  });

  it("rests the light domains around the heavy one, not on one side", () => {
    const map = liveMap({ heavy: 814, a: 107, b: 63, c: 19 });
    reheat(map.sim, 1);
    map.settle();
    const at = map.centres();
    const angles = ["a", "b", "c"].map((d) => Math.atan2(at[d]!.y - at.heavy!.y, at[d]!.x - at.heavy!.x)).sort((x, y) => x - y);
    const empty = Math.max(...angles.map((a, i) => (i ? a - angles[i - 1]! : a + 2 * Math.PI - angles[2]!)));
    assert.ok(empty < Math.PI, `${(empty * 180) / Math.PI}`);
  });

  it("leaves the other domains in place when a leaf is dragged far out and released", () => {
    const map = liveMap(SIZES);
    reheat(map.sim, 1);
    map.settle();
    const before = map.centres();
    const leaf = map.nodes.find((n) => n.id === "ent:mid0")!;
    beginDrag(map.sim);
    for (let i = 1; i <= 120; i++) {
      leaf.fx = leaf.x + (i === 1 ? 1500 : 0);
      leaf.fy = leaf.y;
      advanceSim(map.sim);
    }
    leaf.fx = leaf.fy = null;
    endDrag(map.sim, true);
    map.settle();
    const after = map.centres();
    for (const d of ["small", "big"]) {
      const moved = Math.hypot(after[d]!.x - before[d]!.x, after[d]!.y - before[d]!.y);
      assert.ok(moved < 80, `${d} moved ${moved}`);
    }
    const names = Object.keys(SIZES);
    for (const [i, a] of names.entries())
      for (const b of names.slice(i + 1))
        assert.ok(Math.hypot(after[a]!.x - after[b]!.x, after[a]!.y - after[b]!.y) > after[a]!.r + after[b]!.r, `${a} overlaps ${b}`);
  });

  it("gives the same positions for the same input", () => {
    assert.deepEqual(circles("planets").at, circles("planets").at);
  });

  it("gives an unassigned node its linked parent's domain", () => {
    const extra = {
      ...graph,
      nodes: [...graph.nodes, { id: "work:w", kind: "work", label: "w" }],
      edges: [...graph.edges, { source: "sec:mid", target: "work:w", kind: "hierarchy" }],
    } as unknown as KbGraph;
    const { planets } = toCanvasData(extra, { groupBy: "domain", layoutMode: "planets" });
    assert.ok(planets!.find((p) => p.members.includes("sec:mid"))!.members.includes("work:w"));
  });

  it("leaves the one-circle layout as it was", () => {
    const ids = ["dom:a", "sec:a", "ent:1", "ent:2", "dom:b", "ent:3"];
    const edges = [
      ["dom:a", "sec:a"],
      ["sec:a", "ent:1"],
      ["sec:a", "ent:2"],
      ["dom:b", "ent:3"],
    ].map(([from, to]) => ({ from: from!, to: to! }));
    const clusters = [{ members: ids.slice(0, 4) }, { members: ids.slice(4) }];
    const at = incrementalLayout(
      ids.map((id) => ({ id })),
      edges,
      new Map(),
      { clusters, groups: [{ members: ids }] },
    );
    assert.deepEqual(
      [...at].map(([id, p]) => [id, Math.round(p.x * 1000) / 1000, Math.round(p.y * 1000) / 1000]),
      [
        ["dom:a", 42.914, 8.708],
        ["sec:a", 2.319, 2.617],
        ["ent:1", 12.456, 43.041],
        ["ent:2", -30.409, 28.225],
        ["dom:b", 4.307, -55.072],
        ["ent:3", -35.505, -42.243],
      ],
    );
  });

  it("saves each layout's positions without touching the other's", () => {
    const circle = { "dom:a": { x: 1, y: 2 } };
    const all = sanitizePositions({ ...circle, ...storedPositions({ "dom:a": { x: 9, y: 9 } }, true) });
    assert.deepEqual([...layoutPositions(new Map(Object.entries(all)), false)], Object.entries(circle));
    assert.deepEqual([...layoutPositions(new Map(Object.entries(all)), true)], [["dom:a", { x: 9, y: 9 }]]);
  });

  it("round-trips the layout setting and defaults to one circle", () => {
    assert.equal(sanitizeRenderSettings({ layoutMode: "planets" }).layoutMode, "planets");
    assert.equal(sanitizeRenderSettings({ layoutMode: "galaxy" }).layoutMode, "circle");
  });
});

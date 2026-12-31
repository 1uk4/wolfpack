import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { toCanvasData } from "./kb-graph-model.ts";
import type { KbGraph } from "./kb-types.ts";
import { incrementalLayout } from "./layout.ts";
import { planetsOverlap } from "./planets.ts";
import { sanitizeRenderSettings } from "./settings/schema.ts";

const SIZES = { small: 3, big: 40, mid: 12 };

const graph = {
  domains: Object.keys(SIZES).map((name) => ({ name, label: name })),
  nodes: Object.entries(SIZES).flatMap(([d, n]) => [
    { id: `dom:${d}`, kind: "domain", label: d, domain: d },
    { id: `sec:${d}`, kind: "section", label: d, domain: d, sectionId: d },
    ...Array.from({ length: n }, (_, i) => ({ id: `ent:${d}${i}`, kind: "entry", label: `${i}`, domain: d, sectionId: d })),
  ]),
  edges: Object.entries(SIZES).flatMap(([d, n]) => [
    { source: `dom:${d}`, target: `sec:${d}`, kind: "hierarchy" },
    ...Array.from({ length: n }, (_, i) => ({ source: `sec:${d}`, target: `ent:${d}${i}`, kind: "hierarchy" })),
  ]),
} as unknown as KbGraph;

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
    const { data, at, of, gap } = circles("planets");
    for (const [a, b] of [
      ["small", "big"],
      ["small", "mid"],
      ["big", "mid"],
    ])
      assert.ok(gap(a!, b!) > 20, `${a} ${b} ${gap(a!, b!)}`);
    const far = (d: string) => Math.hypot(of(d).x, of(d).y);
    assert.ok(far("big") < far("mid") && far("big") < far("small"));
    assert.equal(planetsOverlap(data.planets!, at), false);
  });

  it("rests grouped domains closer than ungrouped ones", () => {
    const grouped = circles("planets", [{ id: "g", name: "g", color: null, icon: null, domains: ["small", "mid"] }]);
    assert.ok(grouped.gap("small", "mid") < circles("planets").gap("small", "mid") - 20);
  });

  it("gives the same positions for the same input", () => {
    assert.deepEqual(circles("planets").at, circles("planets").at);
  });

  it("keeps the hierarchy links of the one-circle layout", () => {
    assert.deepEqual(circles("planets").data.edges, toCanvasData(graph, { groupBy: "section" }).edges);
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

  it("round-trips the layout setting and defaults to one circle", () => {
    assert.equal(sanitizeRenderSettings({ layoutMode: "planets" }).layoutMode, "planets");
    assert.equal(sanitizeRenderSettings({ layoutMode: "galaxy" }).layoutMode, "circle");
  });
});

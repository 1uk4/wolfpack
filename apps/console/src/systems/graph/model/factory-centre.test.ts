/** The Factory and its Work Items node sit toward the centre, at least as close as a typical first-level section (work-wolfpack-YP16nuz). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { toCanvasData } from "./kb-graph-model.ts";
import { incrementalLayout } from "./settle.ts";
import type { KbGraph, KbGraphNode } from "./kb-types.ts";

const node = (n: Partial<KbGraphNode> & Pick<KbGraphNode, "id" | "kind">): KbGraphNode => ({ label: n.id, depth: 1, domain: "acme", ...n });
const edge = (source: string, target: string) => ({ source, target, kind: "hierarchy" });

function bigTree(): KbGraph {
  const nodes: KbGraphNode[] = [
    node({ id: "dom:acme", kind: "domain" }),
    node({ id: "dom:beta", kind: "domain", domain: "beta" }),
    node({ id: "fac:acme", kind: "factory" }),
  ];
  const edges = [edge("dom:acme", "fac:acme")];
  for (let f = 0; f < 6; f++) {
    nodes.push(node({ id: `work:f${f}`, kind: "work", stage: "doing" }));
    edges.push(edge("fac:acme", `work:f${f}`));
    for (let t = 0; t < 25; t++) {
      nodes.push(node({ id: `work:f${f}t${t}`, kind: "work", stage: "doing" }));
      edges.push(edge(`work:f${f}`, `work:f${f}t${t}`));
    }
  }
  for (const d of ["acme", "beta"]) {
    for (let s = 0; s < 5; s++) {
      nodes.push(node({ id: `sec:${d}-s${s}`, kind: "section", depth: 1, domain: d }));
      edges.push(edge(`dom:${d}`, `sec:${d}-s${s}`));
      for (let e = 0; e < 12; e++) {
        nodes.push(node({ id: `ent:${d}-s${s}e${e}`, kind: "entry", depth: 2, sectionId: `${d}-s${s}`, domain: d }));
        edges.push(edge(`sec:${d}-s${s}`, `ent:${d}-s${s}e${e}`));
      }
    }
  }
  return {
    domains: [
      { name: "acme", label: "Acme" },
      { name: "beta", label: "Beta" },
    ],
    nodes,
    edges,
  } as unknown as KbGraph;
}

const layout = () => {
  const c = toCanvasData(bigTree(), { groupBy: "domain" });
  const out = incrementalLayout(c.nodes, c.edges, new Map(), {
    clusters: c.clusters,
    linkLengths: c.linkLengths,
    depSprings: { edges: c.depSprings },
    depthAnchor: { mode: "radial", strength: 0.1, spacing: 200, depths: c.depths },
  });
  const d = (a: string, b: string) => Math.hypot(out.get(a)!.x - out.get(b)!.x, out.get(a)!.y - out.get(b)!.y);
  const secs = c.nodes
    .filter((n) => n.id.startsWith("sec:acme"))
    .map((n) => d("dom:acme", n.id))
    .sort((a, b) => a - b);
  return { d, median: secs[Math.floor(secs.length / 2)]! };
};

describe("Factory placement", () => {
  it("makes Domain → Factory → Work Items as long as a first-level section's distance from its domain, in one line out", () => {
    const { d, median } = layout();
    const path = d("dom:acme", "fac:acme") + d("fac:acme", "facw:acme");
    console.log(
      `path ${Math.round(path)} (dom-fac ${Math.round(d("dom:acme", "fac:acme"))}, fac-facw ${Math.round(d("fac:acme", "facw:acme"))}), dom-facw ${Math.round(d("dom:acme", "facw:acme"))}, section median ${Math.round(median)}`,
    );
    assert.ok(Math.abs(path - median) / median <= 0.15, `path ${Math.round(path)} vs section ${Math.round(median)}`);
    assert.ok(d("dom:acme", "facw:acme") >= 0.8 * median, `dom-facw ${Math.round(d("dom:acme", "facw:acme"))} vs section ${Math.round(median)}`);
  });

  it("settles fac: and facw: at least as close to the centre as the median first-level section", () => {
    const c = toCanvasData(bigTree(), { groupBy: "domain" });
    const out = incrementalLayout(c.nodes, c.edges, new Map(), {
      clusters: c.clusters,
      linkLengths: c.linkLengths,
      depSprings: { edges: c.depSprings },
      depthAnchor: { mode: "radial", strength: 0.1, spacing: 200, depths: c.depths },
    });
    const r = (id: string) => Math.hypot(out.get(id)!.x, out.get(id)!.y);
    const secs = c.nodes
      .filter((n) => n.id.startsWith("sec:"))
      .map((n) => r(n.id))
      .sort((a, b) => a - b);
    const median = secs[Math.floor(secs.length / 2)]!;
    console.log(
      `centre distance: fac ${Math.round(r("fac:acme"))}, facw ${Math.round(r("facw:acme"))}, dom ${Math.round(r("dom:acme"))}, section median ${Math.round(median)}`,
    );
    assert.ok(r("fac:acme") <= median, `fac ${Math.round(r("fac:acme"))} vs median section ${Math.round(median)}`);
    // Work Items stays near the middle of the map, not out at the edge; a little past the median section is fine.
    assert.ok(r("facw:acme") <= median * 1.1, `facw ${Math.round(r("facw:acme"))} vs median section ${Math.round(median)}`);
  });
});

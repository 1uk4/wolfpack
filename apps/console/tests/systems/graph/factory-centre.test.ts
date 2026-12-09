/** The Factory and its Work Items node sit toward the centre, at least as close as a typical first-level section (work-wolfpack-YP16nuz). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { toCanvasData } from "../../../src/systems/graph/model/kb-graph-model.ts";
import { incrementalLayout } from "../../../src/systems/graph/model/settle.ts";
import type { KbGraph, KbGraphNode } from "../../../src/systems/graph/model/kb-types.ts";

const node = (n: Partial<KbGraphNode> & Pick<KbGraphNode, "id" | "kind">): KbGraphNode => ({ label: n.id, depth: 1, domain: "acme", ...n });
const edge = (source: string, target: string) => ({ source, target, kind: "hierarchy" });

function bigTree(): KbGraph {
	const nodes: KbGraphNode[] = [node({ id: "dom:acme", kind: "domain" }), node({ id: "dom:beta", kind: "domain", domain: "beta" }), node({ id: "fac:acme", kind: "factory" })];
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
	return { domains: [{ name: "acme", label: "Acme" }, { name: "beta", label: "Beta" }], nodes, edges } as unknown as KbGraph;
}

describe("Factory placement", () => {
	it("settles fac: and facw: at least as close to the centre as the median first-level section", () => {
		const c = toCanvasData(bigTree(), { groupBy: "domain" });
		const out = incrementalLayout(c.nodes, c.edges, new Map(), { clusters: c.clusters, linkLengths: c.linkLengths, depSprings: { edges: c.depSprings }, depthAnchor: { mode: "radial", strength: 0.1, spacing: 200, depths: c.depths } });
		const r = (id: string) => Math.hypot(out.get(id)!.x, out.get(id)!.y);
		const secs = c.nodes.filter((n) => n.id.startsWith("sec:")).map((n) => r(n.id)).sort((a, b) => a - b);
		const median = secs[Math.floor(secs.length / 2)]!;
		console.log(`centre distance: fac ${Math.round(r("fac:acme"))}, facw ${Math.round(r("facw:acme"))}, dom ${Math.round(r("dom:acme"))}, section median ${Math.round(median)}`);
		assert.ok(r("fac:acme") <= median, `fac ${Math.round(r("fac:acme"))} vs median section ${Math.round(median)}`);
		assert.ok(r("facw:acme") <= median, `facw ${Math.round(r("facw:acme"))} vs median section ${Math.round(median)}`);
	});
});

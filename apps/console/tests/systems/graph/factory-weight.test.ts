/** The Factory is a heavy hub (work-wolfpack-31ef7Ct): its two children stay close after a full settle, and it sits from its domain like a first-level section, however big the work tree. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { WorkspaceBranch } from "@wolfpack/protocol";
import { withBranchTrees } from "../../../src/systems/graph/model/branch-canvas.ts";
import { toCanvasData } from "../../../src/systems/graph/model/kb-graph-model.ts";
import { createGraphSimulation } from "../../../src/systems/graph/model/force-sim.ts";
import { incrementalLayout } from "../../../src/systems/graph/model/settle.ts";
import type { KbGraph, KbGraphNode } from "../../../src/systems/graph/model/kb-types.ts";

const node = (n: Partial<KbGraphNode> & Pick<KbGraphNode, "id" | "kind">): KbGraphNode => ({ label: n.id, depth: 1, domain: "acme", ...n });
const row = (name: string, o: Partial<WorkspaceBranch> = {}): WorkspaceBranch => ({ name, kind: "feature", parent: "main", path: null, ahead: 0, behind: 0, merged: false, tip: "abc", ...o });

describe("Factory weight", () => {
	it("keeps Work Items, Workspace and the domain within reach of the Factory with a big work tree", () => {
		const nodes: KbGraphNode[] = [node({ id: "dom:acme", kind: "domain" }), node({ id: "dom:beta", kind: "domain", domain: "beta" }), node({ id: "fac:acme", kind: "factory" })];
		const edges: Array<{ source: string; target: string; kind: string }> = [{ source: "dom:acme", target: "fac:acme", kind: "hierarchy" }];
		for (let f = 0; f < 6; f++) {
			nodes.push(node({ id: `work:f${f}`, kind: "work", stage: "doing" }));
			edges.push({ source: "fac:acme", target: `work:f${f}`, kind: "hierarchy" });
			for (let t = 0; t < 25; t++) {
				nodes.push(node({ id: `work:f${f}t${t}`, kind: "work", stage: "doing" }));
				edges.push({ source: `work:f${f}`, target: `work:f${f}t${t}`, kind: "hierarchy" });
			}
		}
		// A first-level section of comparable size: the Factory must weigh the same against the domain.
		nodes.push(node({ id: "sec:acme-s", kind: "section", depth: 1 }));
		edges.push({ source: "dom:acme", target: "sec:acme-s", kind: "hierarchy" });
		for (let e = 0; e < 25; e++) {
			nodes.push(node({ id: `ent:acme-e${e}`, kind: "entry", depth: 2, sectionId: "acme-s" }));
			edges.push({ source: "sec:acme-s", target: `ent:acme-e${e}`, kind: "hierarchy" });
		}
		const g = { domains: [{ name: "acme", label: "Acme" }, { name: "beta", label: "Beta" }], nodes, edges } as unknown as KbGraph;
		const branches = [row("main", { kind: "home", parent: null }), ...Array.from({ length: 8 }, (_, i) => row(`feat/g${i}`))];
		const c = withBranchTrees(toCanvasData(g, { groupBy: "domain" }), { "ws:acme": branches }, [{ id: "ws:acme", label: "Acme", kind: "git" }]);
		const out = incrementalLayout(c.nodes, c.edges, new Map(), { clusters: c.clusters, linkLengths: c.linkLengths, depSprings: { edges: c.depSprings }, depthAnchor: { mode: "radial", strength: 0.1, spacing: 200, depths: c.depths } });
		const d = (a: string, b: string) => Math.hypot(out.get(a)!.x - out.get(b)!.x, out.get(a)!.y - out.get(b)!.y);
		const m = { domSec: d("dom:acme", "sec:acme-s"), domFac: d("dom:acme", "fac:acme"), facW: d("fac:acme", "facw:acme"), facS: d("fac:acme", "facs:acme"), sBr: d("facs:acme", "br:ws:acme:feat/g0") };
		assert.ok(m.facW > m.facS + 40, `Work Items stands further out than the Workspace: fac→facw ${Math.round(m.facW)}, fac→facs ${Math.round(m.facS)}`);
		assert.ok(m.facW < 320, `fac→facw ${Math.round(m.facW)}`);
		assert.ok(m.facS < 180, `fac→facs ${Math.round(m.facS)}`);
		const ratio = m.domFac / m.domSec;
		assert.ok(ratio > 0.75 && ratio < 1.33, `dom→fac ${Math.round(m.domFac)} weighs like a first-level section, dom→sec ${Math.round(m.domSec)}`);
	});

	it("gives the domain → Factory link the same rest length and strength as a first-level section's link", () => {
		const ids = ["dom:acme", "fac:acme", "facw:acme", "facs:acme", "sec:acme-s", "ent:acme-e0", "ent:acme-e1"];
		const nodes = ids.map((id) => ({ id }));
		const edges = [
			{ from: "dom:acme", to: "fac:acme" },
			{ from: "fac:acme", to: "facw:acme" },
			{ from: "fac:acme", to: "facs:acme" },
			{ from: "dom:acme", to: "sec:acme-s" },
			{ from: "sec:acme-s", to: "ent:acme-e0" },
			{ from: "sec:acme-s", to: "ent:acme-e1" },
		];
		const sim = createGraphSimulation(nodes, edges);
		const link = sim.force("link") as unknown as { links(): Array<{ source: { id: string }; target: { id: string } }>; distance(): (l: unknown, i: number, all: unknown[]) => number; strength(): (l: unknown, i: number, all: unknown[]) => number };
		const all = link.links();
		const find = (a: string, b: string) => all.findIndex((l) => l.source.id === a && l.target.id === b);
		const fac = find("dom:acme", "fac:acme");
		const sec = find("dom:acme", "sec:acme-s");
		assert.equal(link.distance()(all[fac], fac, all), link.distance()(all[sec], sec, all), "rest length");
		assert.equal(link.strength()(all[fac], fac, all), link.strength()(all[sec], sec, all), "strength");
	});
});

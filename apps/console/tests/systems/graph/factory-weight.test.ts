/** The Factory is a heavy hub (work-wolfpack-31ef7Ct): its two children and the domain stay close after a full settle, however big the work tree. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { WorkspaceBranch } from "@wolfpack/protocol";
import { withBranchTrees } from "../../../src/systems/graph/model/branch-canvas.ts";
import { toCanvasData } from "../../../src/systems/graph/model/kb-graph-model.ts";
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
		const g = { domains: [{ name: "acme", label: "Acme" }, { name: "beta", label: "Beta" }], nodes, edges } as unknown as KbGraph;
		const branches = [row("main", { kind: "home", parent: null }), ...Array.from({ length: 8 }, (_, i) => row(`feat/g${i}`))];
		const c = withBranchTrees(toCanvasData(g, { groupBy: "domain" }), { "ws:acme": branches }, [{ id: "ws:acme", label: "Acme", kind: "git" }]);
		const out = incrementalLayout(c.nodes, c.edges, new Map(), { clusters: c.clusters, linkLengths: c.linkLengths, depSprings: { edges: c.depSprings }, depthAnchor: { mode: "radial", strength: 0.1, spacing: 200, depths: c.depths } });
		const d = (a: string, b: string) => Math.hypot(out.get(a)!.x - out.get(b)!.x, out.get(a)!.y - out.get(b)!.y);
		const m = { domFac: d("dom:acme", "fac:acme"), facW: d("fac:acme", "facw:acme"), facS: d("fac:acme", "facs:acme"), sBr: d("facs:acme", "br:ws:acme:feat/g0") };
		assert.ok(m.facW < 180, `fac→facw ${Math.round(m.facW)}`);
		assert.ok(m.facS < 180, `fac→facs ${Math.round(m.facS)}`);
		assert.ok(m.domFac < 180, `dom→fac ${Math.round(m.domFac)}`);
		assert.ok(m.domFac > 85, `dom→fac stands clear of the domain node: ${Math.round(m.domFac)}`);
	});
});

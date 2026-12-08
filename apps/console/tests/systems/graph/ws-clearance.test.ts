/** Workspace outlines stay out of their domain's KB region while the layout runs (work-wolfpack-Bl5y0M6). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { clearWorkspaceTrees } from "../../../src/systems/graph/model/ws-clearance.ts";

type ClearNode = { id: string; x: number; y: number };
const groups = [{ id: "ws:acme", members: ["br:ws:acme:main", "br:ws:acme:feat"] }];
const edges = [{ from: "dom:acme", to: "sec:acme:a" }, { from: "sec:acme:a", to: "ent:kb-acme-1" }];
const mk = (list: Array<[string, number, number]>): Map<string, ClearNode> => new Map(list.map(([id, x, y]) => [id, { id, x, y }]));
const dist = (a: ClearNode, b: ClearNode) => Math.hypot(a.x - b.x, a.y - b.y);

describe("clearWorkspaceTrees", () => {
	it("moves a tree out of a domain cluster that grew over it", () => {
		const nodes = mk([["dom:acme", 500, 0], ["sec:acme:a", 560, 0], ["ent:kb-acme-1", 700, 40], ["ent:kb-acme-2", 620, -60], ["br:ws:acme:main", 640, 0], ["br:ws:acme:feat", 670, 20]]);
		clearWorkspaceTrees(nodes, groups, edges, []);
		const tree = [nodes.get("br:ws:acme:main")!, nodes.get("br:ws:acme:feat")!];
		const cx = (tree[0]!.x + tree[1]!.x) / 2, cy = (tree[0]!.y + tree[1]!.y) / 2;
		const rim = Math.max(...tree.map((t) => Math.hypot(t.x - cx, t.y - cy))) + 90 + 24;
		for (const id of ["dom:acme", "sec:acme:a", "ent:kb-acme-1"]) {
			const n = nodes.get(id)!;
			assert.ok(Math.hypot(n.x - cx, n.y - cy) >= rim, `${id} inside the rim`);
		}
	});

	it("leaves a tree that is already clear where it is", () => {
		const nodes = mk([["dom:acme", 500, 0], ["sec:acme:a", 520, 0], ["br:ws:acme:main", 1500, 0], ["br:ws:acme:feat", 1520, 0]]);
		clearWorkspaceTrees(nodes, groups, edges, []);
		assert.deepEqual([nodes.get("br:ws:acme:main")!.x, nodes.get("br:ws:acme:feat")!.x], [1500, 1520]);
	});

	it("keeps two workspaces' trees apart and never moves KB nodes", () => {
		const g2 = [...groups, { id: "ws:beta", members: ["br:ws:beta:main"] }];
		const nodes = mk([["dom:acme", 500, 0], ["sec:acme:a", 560, 0], ["dom:beta", 500, 60], ["br:ws:acme:main", 600, 0], ["br:ws:acme:feat", 620, 0], ["br:ws:beta:main", 600, 40]]);
		clearWorkspaceTrees(nodes, g2, [{ from: "dom:acme", to: "sec:acme:a" }], []);
		assert.deepEqual([nodes.get("dom:acme")!.x, nodes.get("sec:acme:a")!.x], [500, 560]);
		assert.ok(dist(nodes.get("br:ws:acme:main")!, nodes.get("br:ws:beta:main")!) > 180);
	});
});

describe("clearWorkspaceTrees against a lopsided cluster", () => {
	it("ends clear of every KB node, label included, when a bulge points at the tree", () => {
		// 30 nodes close round dom, plus a 3-node bulge toward the tree: a p90 circle round dom ignores the bulge.
		const list: Array<[string, number, number]> = [["dom:acme", 800, 0], ["br:ws:acme:main", 1000, 0], ["br:ws:acme:feat", 1020, 10]];
		const edges2: Array<{ from: string; to: string }> = [];
		for (let i = 0; i < 30; i++) { list.push([`ent:k${i}`, 800 - 60 * Math.cos(i), 60 * Math.sin(i)]); edges2.push({ from: "dom:acme", to: `ent:k${i}` }); }
		for (const [i, p] of [[0, [1060, 0]], [1, [1100, 40]], [2, [1100, -40]]] as const) { list.push([`ent:b${i}`, p[0], p[1]]); edges2.push({ from: "dom:acme", to: `ent:b${i}` }); }
		const nodes = mk(list);
		clearWorkspaceTrees(nodes, groups, edges2, []);
		const a = nodes.get("br:ws:acme:main")!, b = nodes.get("br:ws:acme:feat")!;
		const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
		const rim = Math.max(Math.hypot(a.x - cx, a.y - cy), Math.hypot(b.x - cx, b.y - cy)) + 90;
		for (const [id, n] of nodes) {
			if (id.startsWith("br:")) continue;
			assert.ok(Math.hypot(n.x - cx, n.y - cy) >= rim + 24, `${id} inside the outline`);
			assert.ok(Math.hypot(n.x - cx, n.y - (cy - rim - 12)) >= 60, `${id} under the label`);
		}
	});
});

describe("a tree that arrives after the graph has settled (real id shapes)", () => {
	it("lands clear of every node, including another domain's cluster that sits on its ray", async () => {
		const { incrementalLayout } = await import("../../../src/systems/graph/model/layout.ts");
		const known = new Map<string, { x: number; y: number }>([["dom:acme", { x: 500, y: 0 }], ["fac:acme", { x: 540, y: 20 }], ["sec:sec-acme-a1", { x: 560, y: 0 }], ["ent:kb-acme-e1", { x: 590, y: 30 }], ["work:work-acme-w1", { x: 520, y: -40 }], ["dom:beta", { x: 900, y: 0 }]]);
		const edges = [{ from: "dom:acme", to: "fac:acme" }, { from: "fac:acme", to: "work:work-acme-w1" }, { from: "dom:acme", to: "sec:sec-acme-a1" }, { from: "sec:sec-acme-a1", to: "ent:kb-acme-e1" }];
		// beta's cluster: a ring of entries 150 round dom:beta, right where a tree seeded beyond acme's extent would land.
		for (let i = 0; i < 12; i++) {
			known.set(`ent:kb-beta-e${i}`, { x: 900 + 150 * Math.cos((i / 12) * 2 * Math.PI), y: 150 * Math.sin((i / 12) * 2 * Math.PI) });
			edges.push({ from: "dom:beta", to: `ent:kb-beta-e${i}` });
		}
		const br = ["br:ws:acme:main", "br:ws:acme:feat/a", "br:ws:acme:feat/b"];
		const nodes = [...known.keys(), ...br].map((id) => ({ id }));
		const out = incrementalLayout(nodes, [...edges, { from: br[1]!, to: br[0]! }, { from: br[2]!, to: br[0]! }], known, { groups: [{ id: "ws:acme", members: br }], clusters: [{ members: ["dom:acme", "fac:acme", "sec:sec-acme-a1", "ent:kb-acme-e1", "work:work-acme-w1"] }, { members: [...known.keys()].filter((k) => k.includes("beta")) }] });
		const t = br.map((id) => out.get(id)!);
		const cx = t.reduce((s, p) => s + p.x, 0) / t.length, cy = t.reduce((s, p) => s + p.y, 0) / t.length;
		const rim = Math.max(...t.map((p) => Math.hypot(p.x - cx, p.y - cy))) + 90;
		for (const [id, p] of out) {
			if (id.startsWith("br:")) continue;
			assert.ok(Math.hypot(p.x - cx, p.y - cy) >= rim + 24, `${id} inside the outline`);
			assert.ok(Math.hypot(p.x - cx, p.y - (cy - rim - 12)) >= 60, `${id} under the label`);
		}
	});
});

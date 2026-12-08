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

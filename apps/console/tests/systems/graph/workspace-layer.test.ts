import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sanitizePositions } from "../../../src/systems/graph/model/graph-persistence.ts";
import { branchOffsets, layerGoals, WorkspaceLayer, WS_KEEP_APART, WS_SLOT_DIST } from "../../../src/systems/graph/model/live/workspace-layer.ts";
import { treeDisplacements, type WsTreeRef } from "../../../src/systems/graph/model/live/workspace-pull.ts";

const A = "br:ws:acme:feat/a";
const B = "br:ws:acme:feat/a--sub";
const C = "br:ws:acme:feat/c";
const tree: WsTreeRef = {
	id: "ws:acme",
	members: ["facs:acme", A, B, C],
	branches: [
		{ node: A, branch: "feat/a", parent: "facs:acme", thread: null },
		{ node: B, branch: "feat/a--sub", parent: A, thread: null },
		{ node: C, branch: "feat/c", parent: "facs:acme", thread: null },
	],
};
const FAC = { x: 100, y: 50 };
const settle = (layer: WorkspaceLayer, held: (id: string) => { x: number; y: number } | null = () => null, secs = 8) => {
	for (let i = 0; i < secs * 60; i++) layer.step([tree], () => FAC, held, 1 / 60, false);
};

describe("the Workspace layer", () => {
	it("aims each branch at its parent's position plus its laid-out offset, and the Workspace at a slot beside its Factory", () => {
		const parent = { x: 300, y: -20 };
		const off = branchOffsets(tree);
		const goals = layerGoals(tree, FAC, (id) => (id === A ? parent : undefined));
		const b = goals.get(B)!;
		assert.ok(Math.abs(b.x - (parent.x + off.get(B)!.x)) < 1e-9 && Math.abs(b.y - (parent.y + off.get(B)!.y)) < 1e-9);
		const ws = goals.get("facs:acme")!;
		assert.ok(Math.abs(Math.hypot(ws.x - FAC.x, ws.y - FAC.y) - WS_SLOT_DIST) < 1e-9);
		const pts = [...goals].filter(([id]) => id !== "facs:acme").map(([, p]) => p);
		for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) assert.ok(Math.hypot(pts[i]!.x - pts[j]!.x, pts[i]!.y - pts[j]!.y) >= WS_KEEP_APART - 1e-6);
	});

	it("floats to its goals, follows a held node, and floats back after release (reporting the id to save)", () => {
		const layer = new WorkspaceLayer();
		settle(layer);
		const home = layer.pos(C)!;
		const goal = layerGoals(tree, FAC, (id) => layer.pos(id)).get(C)!;
		assert.ok(Math.hypot(home.x - goal.x, home.y - goal.y) < 0.1);
		const drop = { x: home.x + 200, y: home.y - 150 };
		settle(layer, (id) => (id === C ? drop : null), 1);
		assert.deepEqual(layer.pos(C), drop);
		assert.equal(layer.body(C)!.pinned, true);
		const released = layer.step([tree], () => FAC, () => null, 1 / 60, false);
		assert.deepEqual(released, [C]);
		settle(layer);
		const back = layer.pos(C)!;
		assert.ok(Math.hypot(back.x - home.x, back.y - home.y) < 0.5);
	});

	it("a pulled branch moves its active parent and the Workspace, measured on the layer's own positions", () => {
		const layer = new WorkspaceLayer();
		settle(layer);
		const d = treeDisplacements(tree, new Map([[B, { x: 60, y: 0 }]]), (id) => layer.pos(id) ?? null);
		assert.ok((d.get(B)?.x ?? 0) > 0 && (d.get(A)?.x ?? 0) > 0 && (d.get("facs:acme")?.x ?? 0) > 0);
	});

	it("saves workspace nodes under their own ids", () => {
		assert.deepEqual(sanitizePositions({ "facs:acme": { x: 1, y: 2 }, [A]: { x: 3, y: 4 } }), { "facs:acme": { x: 1, y: 2 }, [A]: { x: 3, y: 4 } });
	});
});

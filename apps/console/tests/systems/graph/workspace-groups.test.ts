import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { adaptGraph } from "../../../src/systems/graph/api/adapter.ts";
import { toCanvasData } from "../../../src/systems/graph/model/kb-graph-model.ts";
import { withBranchTrees } from "../../../src/systems/graph/model/branch-canvas.ts";
import { workspaceGroups } from "../../../src/systems/graph/model/workspace-groups.ts";

const graph = {
	nodes: [
		{ id: "ws:acme", kind: "workspace" as const, label: "Acme", counts: { git: 1 } as Record<string, number> },
		{ id: "ws:empty", kind: "workspace" as const, label: "Empty" },
		{ id: "ws:notes", kind: "workspace" as const, label: "Notes", counts: { folder: 1 } as Record<string, number> },
		{ id: "work:work-acme-A1", kind: "work-item" as const, label: "Ship" },
		{ id: "thr:t1", kind: "thread" as const, label: "t1" },
		{ id: "ent:e1", kind: "kb-entry" as const, label: "Pricing" },
		{ id: "wolf:alpha", kind: "wolf" as const, label: "alpha" },
	],
	edges: [
		{ from: "work:work-acme-A1", to: "ws:acme", kind: "in" as const },
		{ from: "thr:t1", to: "ws:acme", kind: "in" as const },
		{ from: "ent:e1", to: "ws:acme", kind: "in" as const },
		{ from: "wolf:alpha", to: "ws:acme", kind: "in" as const },
		{ from: "thr:t1", to: "work:work-acme-A1", kind: "bound-to" as const },
	],
};

describe("workspaceGroups", () => {
	it("lists every workspace with its label and kind: git when the hub counts a repo, folder only when it says so, else unknown", () => {
		assert.deepEqual(workspaceGroups(graph), [
			{ id: "ws:acme", label: "Acme", kind: "git" },
			{ id: "ws:empty", label: "Empty", kind: "unknown" },
			{ id: "ws:notes", label: "Notes", kind: "folder" },
		]);
	});

	it("leaves work, thread and KB nodes in their groups: a workspace adds a node and a tree, never a group", () => {
		const kb = { nodes: [{ id: "dom:acme", kind: "domain", label: "Acme", domain: "acme" }, { id: "work:A1", kind: "work", label: "Ship", domain: "acme" }], edges: [], domains: [] } as never;
		const data = adaptGraph(kb, { v: 1, pack: "p", at: 1, ...graph } as never);
		const plain = toCanvasData(kb, { groupBy: "domain" });
		assert.deepEqual(plain.groups, []);
		const tree = [{ name: "main", kind: "home", parent: null, path: null, ahead: 0, behind: 0, merged: false, tip: "a" }] as never;
		const out = withBranchTrees(plain, { "ws:acme": tree }, data.workspaces);
		assert.deepEqual(out.groups, []);
		assert.deepEqual(out.wsTrees, [{ id: "ws:acme", members: ["facs:acme"], branches: [], home: { node: "facs:acme", branch: "main", path: null } }]);
		assert.equal(out.nodes.find((n) => n.id === "work:A1")!.color, plain.nodes.find((n) => n.id === "work:A1")!.color);
	});
});

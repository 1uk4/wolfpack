import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { adaptGraph } from "../../../src/systems/graph/api/adapter.ts";
import { toCanvasData } from "../../../src/systems/graph/model/kb-graph-model.ts";
import { canvasWorkspaceGroups, centreIcons, workspaceGroups } from "../../../src/systems/graph/model/workspace-groups.ts";

const graph = {
	nodes: [
		{ id: "ws:acme", kind: "workspace" as const, label: "Acme", counts: { git: 1 } },
		{ id: "ws:empty", kind: "workspace" as const, label: "Empty" },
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
	it("draws the centre glyph on the dom: node: git-branch for a git workspace, folder otherwise", () => {
		const folder = { ...graph, nodes: graph.nodes.map((n) => (n.id === "ws:acme" ? { id: n.id, kind: n.kind, label: n.label } : n)) };
		const ids = ["dom:acme", "work:work-acme-A1"];
		assert.deepEqual(centreIcons(workspaceGroups(graph), ids), [{ node: "dom:acme", icon: "git-branch", group: "ws:acme" }]);
		assert.deepEqual(centreIcons(workspaceGroups(folder), ids), [{ node: "dom:acme", icon: "folder", group: "ws:acme" }]);
	});

	it("collects work items, threads and KB entries from in-edges, skipping wolves and empty workspaces", () => {
		assert.deepEqual(workspaceGroups(graph), [{ id: "ws:acme", label: "Acme", kind: "git", members: { work: ["work:work-acme-A1"], threads: ["thr:t1"], kb: ["ent:e1"] } }]);
	});

	it("keeps only drawn members and adds KB nodes of the workspace's domain", () => {
		const out = canvasWorkspaceGroups(workspaceGroups(graph), [{ id: "work:work-acme-A1" }, { id: "kb1", domain: "acme" }, { id: "other", domain: "globex" }], "#888888");
		assert.deepEqual(out, [{ id: "ws:acme", label: "Acme", color: "#888888", icon: "git-branch", members: ["work:work-acme-A1", "kb1"], parts: [["work:work-acme-A1", "kb1"]] }]);
	});

	it("reaches the canvas as a group whose work member is the map's node id", () => {
		const kb = { nodes: [{ id: "work:A1", kind: "work", label: "Ship", domain: "acme" }], edges: [], domains: [] } as never;
		const pack = { v: 1, pack: "p", at: 1, ...graph } as never;
		const data = adaptGraph(kb, pack);
		const canvas = toCanvasData(kb, { groupBy: "domain", workspaces: data.workspaces });
		assert.deepEqual(canvas.groups.map((g) => [g.id, g.label, g.members]), [["ws:acme", "Acme", ["work:A1"]]]);
	});
});

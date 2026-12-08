import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canvasWorkspaceGroups, workspaceGroups } from "../../../src/systems/graph/model/workspace-groups.ts";

const graph = {
	nodes: [
		{ id: "ws:acme", kind: "workspace" as const, label: "Acme" },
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
	it("collects work items, threads and KB entries from in-edges, skipping wolves and empty workspaces", () => {
		assert.deepEqual(workspaceGroups(graph), [{ id: "ws:acme", label: "Acme", members: { work: ["work:work-acme-A1"], threads: ["thr:t1"], kb: ["ent:e1"] } }]);
	});

	it("keeps only drawn members and adds KB nodes of the workspace's domain", () => {
		const out = canvasWorkspaceGroups(workspaceGroups(graph), [{ id: "work:work-acme-A1" }, { id: "kb1", domain: "acme" }, { id: "other", domain: "globex" }], "#888888");
		assert.deepEqual(out, [{ id: "ws:acme", label: "Acme", color: "#888888", icon: null, members: ["work:work-acme-A1", "kb1"], parts: [["work:work-acme-A1", "kb1"]] }]);
	});
});

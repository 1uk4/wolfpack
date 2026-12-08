import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { PackGraph, WorkspaceBranch } from "@wolfpack/protocol";
import { adaptGraph } from "../../../src/systems/graph/api/adapter.ts";
import { withBranchTrees } from "../../../src/systems/graph/model/branch-canvas.ts";
import { toCanvasData } from "../../../src/systems/graph/model/kb-graph-model.ts";
import type { KbGraph } from "../../../src/systems/graph/model/kb-types.ts";

const load = <T>(f: string): T => JSON.parse(readFileSync(new URL(`../../fixtures/graph-sample/${f}`, import.meta.url), "utf8")) as T;
const kb = load<KbGraph>("kbg.json");
const sample = load<PackGraph>("pg.json");
/** The sample workspaces are folders; mark them git so their branch trees are outlined. */
const pack = { ...sample, nodes: sample.nodes.map((n) => (n.kind === "workspace" ? { ...n, counts: { ...n.counts, git: 1 } } : n)) } as PackGraph;
const row = (o: Partial<WorkspaceBranch> & { name: string }): WorkspaceBranch => ({ kind: "feature", parent: "main", path: null, ahead: 0, behind: 0, merged: false, tip: "abc", ...o });
const branches = Object.fromEntries(["acme", "alpha", "beta", "gamma"].map((d) => [`ws:${d}`, [row({ name: "main", kind: "home", parent: null }), row({ name: "feat/x" })]]));

describe("workspace bubbles on a real-shape graph", () => {
	for (const groupBy of ["domain", "section"] as const) {
		it(`outlines 4 workspace branch trees and nothing else (groupBy ${groupBy})`, () => {
			const data = adaptGraph(kb, pack);
			const canvas = withBranchTrees(toCanvasData(data.kb, { groupBy }), branches, data.workspaces);
			const ws = canvas.groups.filter((g) => g.id.startsWith("ws:"));
			assert.deepEqual(ws.map((g) => g.id).sort(), ["ws:acme", "ws:alpha", "ws:beta", "ws:gamma"]);
			for (const g of ws) {
				assert.ok(g.members.every((m) => m.startsWith(`br:${g.id}:`)), g.id);
				assert.ok(g.members.includes(`br:${g.id}:feat/x`), g.id);
			}
		});
	}
});

describe("workspace bubble colour", () => {
	it("gives each workspace bubble its own colour, not one shared grey", () => {
		const data = adaptGraph(kb, pack);
		const ws = withBranchTrees(toCanvasData(data.kb, { groupBy: "domain" }), branches, data.workspaces).groups.filter((g) => g.id.startsWith("ws:"));
		assert.equal(new Set(ws.map((g) => g.color)).size, 4);
	});
});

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
const pack = load<PackGraph>("pg.json");
const row = (o: Partial<WorkspaceBranch> & { name: string }): WorkspaceBranch => ({ kind: "feature", parent: "main", path: null, ahead: 0, behind: 0, merged: false, tip: "abc", ...o });
const branches = Object.fromEntries(["acme", "alpha", "beta", "gamma"].map((d) => [`ws:${d}`, [row({ name: "main", kind: "home", parent: null }), row({ name: "feat/x" })]]));

describe("workspace bubbles on a real-shape graph", () => {
	for (const groupBy of ["domain", "section"] as const) {
		it(`draws 4 workspace bubbles with members and branch trees (groupBy ${groupBy})`, () => {
			const data = adaptGraph(kb, pack);
			const canvas = withBranchTrees(toCanvasData(data.kb, { groupBy, workspaces: data.workspaces }), branches);
			const ws = canvas.groups.filter((g) => g.id.startsWith("ws:"));
			assert.deepEqual(ws.map((g) => g.id).sort(), ["ws:acme", "ws:alpha", "ws:beta", "ws:gamma"]);
			for (const g of ws) {
				assert.ok(g.members.filter((m) => m.startsWith("work:")).length >= 4, g.id);
				assert.ok(g.members.includes(`br:${g.id}:feat/x`), g.id);
			}
		});
	}
});

describe("workspace bubble colour", () => {
	it("gives each workspace bubble its own colour, not one shared grey", () => {
		const data = adaptGraph(kb, pack);
		const ws = toCanvasData(data.kb, { groupBy: "domain", workspaces: data.workspaces }).groups.filter((g) => g.id.startsWith("ws:"));
		assert.equal(new Set(ws.map((g) => g.color)).size, 4);
	});
});

/**
 * The Factory split (work-wolfpack-31ef7Ct): fac:<d> has two children, a Work Items node (`facw:<d>`) the work-item tree hangs off and a
 * Workspace node (`facs:<d>`) the branch tree hangs off. The Workspace node carries the workspace glyph; there is no ws outline.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { WorkspaceBranch } from "@wolfpack/protocol";
import { branchNodeTarget, withBranchTrees } from "../../../src/systems/graph/model/branch-canvas.ts";
import { createGraphSimulation } from "../../../src/systems/graph/model/force-sim.ts";
import { incrementalLayout } from "../../../src/systems/graph/model/settle.ts";
import { resolvePositions } from "../../../src/systems/graph/model/graph-persistence.ts";
import { buildLabelTree, eligibleAt } from "../../../src/systems/graph/model/label-lod.ts";
import { toCanvasData } from "../../../src/systems/graph/model/kb-graph-model.ts";
import type { KbGraph, KbGraphNode } from "../../../src/systems/graph/model/kb-types.ts";

const node = (n: Partial<KbGraphNode> & Pick<KbGraphNode, "id" | "kind">): KbGraphNode => ({ label: n.id, depth: 1, domain: "acme", ...n });
const graph = (): KbGraph => ({
	domains: [{ name: "acme", label: "Acme" }],
	nodes: [
		node({ id: "dom:acme", kind: "domain" }),
		node({ id: "fac:acme", kind: "factory" }),
		node({ id: "work:alpha01", kind: "work", stage: "doing" }),
		node({ id: "work:beta002", kind: "work", stage: "doing" }),
	],
	edges: [
		{ source: "dom:acme", target: "fac:acme", kind: "hierarchy" },
		{ source: "fac:acme", target: "work:alpha01", kind: "hierarchy" },
		{ source: "work:alpha01", target: "work:beta002", kind: "hierarchy" },
		{ source: "work:beta002", target: "work:alpha01", kind: "dependsOn" },
	],
} as unknown as KbGraph);
const row = (o: Partial<WorkspaceBranch> & { name: string }): WorkspaceBranch => ({ kind: "feature", parent: "main", path: null, ahead: 0, behind: 0, merged: false, tip: "abc", ...o });
const rows = [row({ name: "main", kind: "home", parent: null }), row({ name: "feat/x" })];
const build = (kind: "git" | "folder" | "unknown", tree: readonly WorkspaceBranch[] | null) =>
	withBranchTrees(toCanvasData(graph(), { groupBy: "domain" }), { "ws:acme": tree }, [{ id: "ws:acme", label: "Acme", kind }]);
const has = (c: { edges: { from: string; to: string }[] }, a: string, b: string) => c.edges.some((e) => e.from === a && e.to === b);

describe("Factory split", () => {
	it("fac has two children; work hangs off Work Items, the branches directly off Workspace (no trunk node)", () => {
		const c = build("git", rows);
		const kids = c.edges.filter((e) => e.from === "fac:acme").map((e) => e.to).sort();
		assert.deepEqual(kids, ["facs:acme", "facw:acme"]);
		assert.ok(has(c, "facw:acme", "work:alpha01") && !has(c, "fac:acme", "work:alpha01"));
		assert.ok(has(c, "work:alpha01", "work:beta002"));
		assert.ok(has(c, "facs:acme", "br:ws:acme:feat/x"));
		assert.equal(c.nodes.some((n) => n.id === "br:ws:acme:main"), false);
		assert.deepEqual(c.depEdges, [{ from: "work:alpha01", to: "work:beta002" }]);
	});

	it("the Factory sub-halo includes both new nodes and the work tree", () => {
		const c = build("git", rows);
		assert.deepEqual([...c.subClusters.find((s) => s.id === "fac:acme")!.members].sort(), ["fac:acme", "facs:acme", "facw:acme", "work:alpha01", "work:beta002"]);
	});

	it("draws the Workspace node as git-branch, folder, or a plain disc by kind and branch rows", () => {
		const icon = (c: ReturnType<typeof build>) => c.glyphs?.find((g) => g.node === "facs:acme")?.icon ?? null;
		assert.equal(icon(build("git", rows)), "git-branch");
		assert.equal(icon(build("unknown", rows)), "git-branch");
		assert.equal(icon(build("folder", null)), "folder");
		const plain = build("unknown", null);
		assert.equal(icon(plain), null);
		assert.ok(plain.nodes.some((n) => n.id === "facs:acme"));
	});

	it("carries the home branch on the Workspace node: its name, status and click target", () => {
		const home = [row({ name: "main", kind: "home", parent: null, ahead: 2, thread: "t1" }), row({ name: "feat/x" })];
		const c = withBranchTrees(toCanvasData(graph(), { groupBy: "domain" }), { "ws:acme": home }, [{ id: "ws:acme", label: "Acme", kind: "git" }]);
		assert.deepEqual(c.wsHome?.["facs:acme"], { branch: "main", status: "ahead", thread: "t1", workId: null });
		assert.deepEqual(branchNodeTarget("facs:acme", { "ws:acme": home }), { thread: "t1" });
		assert.equal(branchNodeTarget("facs:acme", { "ws:acme": rows }), null);
	});

	it("an unknown workspace whose only row is the trunk has no branches, so it stays a plain disc", () => {
		const c = build("unknown", [row({ name: "main", kind: "home", parent: null })]);
		assert.equal(c.glyphs?.some((g) => g.node === "facs:acme"), false);
	});

	it("emits no ws outline group", () => {
		assert.equal(build("git", rows).groups.some((g) => g.id.startsWith("ws:")), false);
	});

	it("lists the workspace tree (Workspace node plus branches) for the live lean", () => {
		const t = build("git", rows).wsTrees ?? [];
		assert.deepEqual(t.map((w) => w.id), ["ws:acme"]);
		assert.deepEqual([...t[0]!.members].sort(), ["br:ws:acme:feat/x", "facs:acme"]);
	});
});

describe("Factory split labels", () => {
	it("labels Work Items and the workspace at the Factory's label level, with the workspace's own name", () => {
		const c = build("git", rows);
		const label = (id: string) => c.nodes.find((n) => n.id === id)!.label;
		assert.equal(label("facw:acme"), "Work Items");
		assert.equal(label("facs:acme"), "Acme");
		const tree = buildLabelTree(c.nodes.map((n) => n.id), c.edges, c.depths);
		assert.equal(tree.get("facw:acme")!.level, tree.get("fac:acme")!.level);
		assert.equal(tree.get("facs:acme")!.level, tree.get("fac:acme")!.level);
	});

	it("shows both labels at the zoom where the Factory's own label shows, and leaves work labels' gate as before", () => {
		const c = build("git", rows);
		const tree = buildLabelTree(c.nodes.map((n) => n.id), c.edges, c.depths);
		const ze = 1.5; // above the Factory's gate (1.4), below one more nesting step (1.4 x 1.6)
		for (const id of ["fac:acme", "facw:acme", "facs:acme"]) {
			const t = tree.get(id)!;
			assert.equal(eligibleAt(t.level, ze, t.sectionLevel), true, id);
		}
		// top-level work sat one nesting step under the Factory before the split, and still does
		assert.equal(tree.get("work:alpha01")!.sectionLevel, 2);
		assert.equal(tree.get("work:beta002")!.sectionLevel, 3);
	});

	it("falls back to the workspace name when the hub gave no label", () => {
		const c = withBranchTrees(toCanvasData(graph(), { groupBy: "domain" }), { "ws:acme": rows }, [{ id: "ws:acme", label: "", kind: "git" }]);
		assert.equal(c.nodes.find((n) => n.id === "facs:acme")!.label, "acme");
	});
});

describe("positions across the split", () => {
	it("keeps saved fac and work positions and seeds the new nodes near their parent", () => {
		const c = build("git", rows);
		const saved = new Map([["dom:acme", { x: 0, y: 0 }], ["fac:acme", { x: 500, y: 300 }], ["work:alpha01", { x: 560, y: 340 }], ["work:beta002", { x: 600, y: 380 }]]);
		const out = resolvePositions(c.nodes, c.edges, saved).positions;
		for (const [id, p] of saved) assert.deepEqual(out.get(id), p);
		const near = (id: string, at: { x: number; y: number }, max: number) => {
			const p = out.get(id)!;
			assert.ok(Math.hypot(p.x - at.x, p.y - at.y) < max, `${id} at ${p.x},${p.y}`);
		};
		near("facw:acme", saved.get("fac:acme")!, 400);
		near("facs:acme", saved.get("fac:acme")!, 400);
		near("br:ws:acme:feat/x", out.get("facs:acme")!, 400);
	});
});

describe("Factory children stay apart", () => {
	it("settles Work Items and Workspace at least 150 apart, with the branch tree beside the Workspace node", () => {
		const g = graph();
		for (let i = 0; i < 30; i++) {
			g.nodes.push(node({ id: `work:w${i}`, kind: "work", stage: "doing" }));
			g.edges.push({ source: "fac:acme", target: `work:w${i}`, kind: "hierarchy" });
		}
		const c = withBranchTrees(toCanvasData(g, { groupBy: "domain" }), { "ws:acme": rows }, [{ id: "ws:acme", label: "Acme", kind: "git" }]);
		const saved = new Map([["dom:acme", { x: 0, y: 0 }], ["fac:acme", { x: 500, y: 300 }], ["work:alpha01", { x: 560, y: 340 }], ["work:beta002", { x: 600, y: 380 }]]);
		const out = incrementalLayout(c.nodes, c.edges, saved, { clusters: c.clusters, linkLengths: c.linkLengths, depSprings: { edges: c.depSprings }, depthAnchor: { mode: "radial", strength: 0.1, spacing: 200, depths: c.depths } });
		const d = (a: string, b: string) => Math.hypot(out.get(a)!.x - out.get(b)!.x, out.get(a)!.y - out.get(b)!.y);
		assert.ok(d("facw:acme", "facs:acme") >= 150, `apart by ${Math.round(d("facw:acme", "facs:acme"))}`);
		assert.ok(d("br:ws:acme:feat/x", "facs:acme") < d("br:ws:acme:feat/x", "facw:acme"));
	});
});

describe("Factory children stay apart in the live sim", () => {
	it("holds Work Items and Workspace 150 apart when links pull them together and nothing else repels them", () => {
		const nodes = [{ id: "fac:acme", x: 0, y: 0 }, { id: "facw:acme", x: 3, y: 0 }, { id: "facs:acme", x: -3, y: 0 }, ...Array.from({ length: 40 }, (_, i) => ({ id: `work:w${i}`, x: 2, y: i % 3 }))];
		const edges = [{ from: "fac:acme", to: "facw:acme" }, { from: "fac:acme", to: "facs:acme" }, ...nodes.slice(3).map((n) => ({ from: "facw:acme", to: n.id })), ...nodes.slice(3, 10).map((n) => ({ from: "facs:acme", to: n.id })), ...nodes.slice(3, 10).map((n) => ({ from: "facs:acme", to: n.id }))];
		// Work nodes bound to both children (a branch bound to a work item) drag them together.
		edges.push(...nodes.slice(3, 12).flatMap((n) => [{ from: n.id, to: "facw:acme" }, { from: n.id, to: "facs:acme" }]));
		const sim = createGraphSimulation(nodes, edges, { chargeStrength: 0, linkStrength: 1, linkLengths: new Map(edges.map((e) => [`${e.from}|${e.to}`, 5])), clusterPull: { clusters: [{ members: nodes.map((n) => n.id) }], strength: 0.3 }, depthAnchor: { mode: "radial", strength: 0.2, spacing: 120, depths: new Map(nodes.map((n) => [n.id, n.id.startsWith("work:") ? 2 : 1])), center: { x: 0, y: 0 } } });
		sim.alpha(1);
		for (let i = 0; i < 300; i++) sim.tick();
		const a = nodes[1]!;
		const b = nodes[2]!;
		const d = Math.hypot(a.x! - b.x!, a.y! - b.y!);
		assert.ok(d >= 150, `apart by ${Math.round(d)}`);
	});
});

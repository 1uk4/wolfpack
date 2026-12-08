import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { WorkspaceBranch } from "@wolfpack/protocol";
import { branchNodeTarget, withBranchTrees } from "../../../src/systems/graph/model/branch-canvas.ts";
import type { KbCanvasData } from "../../../src/systems/graph/model/kb-graph-model.ts";

const row = (o: Partial<WorkspaceBranch> & { name: string }): WorkspaceBranch => ({ kind: "feature", parent: "main", path: null, ahead: 0, behind: 0, merged: false, tip: "abc", ...o });
const canvas = (): KbCanvasData => ({
	nodes: [{ id: "work:aBcDeF1", label: "w", color: "#fff", radius: 1, shape: "disc", ring: 0, dim: false, labelGate: 1, blocked: false }],
	edges: [], depEdges: [], depSprings: [], clusters: [], subClusters: [], depths: new Map(), linkLengths: new Map(), featureProgress: new Map(),
	groups: [],
});
const rows = [
	row({ name: "main", kind: "home", parent: null }),
	row({ name: "feat/aBcDeF1-x", ahead: 2, behind: 1, workId: "work-acme-aBcDeF1", thread: "t1" }),
	row({ name: "feat/old", merged: true }),
];

const acme = [{ id: "ws:acme", label: "Acme", kind: "git" as const }];
describe("withBranchTrees outline", () => {
	it("a ws group holds only the branch nodes and the trunk; a folder workspace or one with no rows gets none", () => {
		const ws = [...acme, { id: "ws:docs", label: "Docs", kind: "folder" as const }, { id: "ws:bare", label: "Bare", kind: "git" as const }];
		const out = withBranchTrees(canvas(), { "ws:acme": rows, "ws:docs": rows, "ws:bare": [] }, ws);
		assert.deepEqual(out.groups.map((g) => g.id), ["ws:acme"]);
		const g = out.groups[0]!;
		assert.equal(g.members.length, 3);
		assert.ok(g.members.every((m) => m.startsWith("br:ws:acme:")));
		assert.deepEqual(g.parts, [g.members]);
	});

	it("draws the git glyph on the trunk and the folder glyph on the dom: node", () => {
		const c = canvas();
		c.nodes.push({ ...c.nodes[0]!, id: "dom:docs" }, { ...c.nodes[0]!, id: "dom:acme" });
		const ws = [...acme, { id: "ws:docs", label: "Docs", kind: "folder" as const }];
		const out = withBranchTrees(c, { "ws:acme": rows }, ws);
		assert.deepEqual((out.glyphs ?? []).map((g) => [g.node, g.icon]).sort(), [["br:ws:acme:main", "git-branch"], ["dom:docs", "folder"]]);
	});
});

describe("withBranchTrees", () => {
	it("adds status-coloured branch nodes, linked to the tree and the work node", () => {
		const out = withBranchTrees(canvas(), { "ws:acme": rows, "ws:docs": null }, acme);
		const f = out.nodes.find((n) => n.id === "br:ws:acme:feat/aBcDeF1-x")!;
		assert.equal(f.label, "feat/aBcDeF1-x +2/-1");
		assert.equal(f.color, "#888888"); // no theme to read in tests: tokenHex falls back to grey
		const old = out.nodes.find((n) => n.id === "br:ws:acme:feat/old")!;
		assert.equal(old.shape, "ring");
		assert.equal(old.dim, true);
		assert.ok(out.edges.some((e) => e.from === "br:ws:acme:feat/aBcDeF1-x" && e.to === "br:ws:acme:main"));
		assert.ok(out.edges.some((e) => e.from === "br:ws:acme:feat/aBcDeF1-x" && e.to === "work:aBcDeF1"));
		assert.equal(out.nodes.length, 4);
	});
});

describe("withBranchTrees work links", () => {
	it("links a branch to its work node when the domain has a hyphen or underscore", () => {
		for (const domain of ["acme-app", "my_dom"]) {
			const c = { ...canvas(), nodes: [{ ...canvas().nodes[0]!, id: "work:aBcDeF1" }] };
			const out = withBranchTrees(c, { "ws:acme": [row({ name: "main", kind: "home", parent: null }), row({ name: "feat/aBcDeF1-x", workId: `work-${domain}-aBcDeF1` })] });
			assert.ok(out.edges.some((e) => e.from === "br:ws:acme:feat/aBcDeF1-x" && e.to === "work:aBcDeF1"), domain);
		}
	});
});

describe("branchNodeTarget", () => {
	it("opens the thread when live, else the work item, else nothing", () => {
		const t = { "ws:acme": rows };
		assert.deepEqual(branchNodeTarget("br:ws:acme:feat/aBcDeF1-x", t), { thread: "t1" });
		assert.equal(branchNodeTarget("br:ws:acme:feat/old", t), null);
		assert.equal(branchNodeTarget("work:aBcDeF1", t), null);
	});
});

describe("withBranchTrees readability", () => {
	it("draws home larger than open branches, open larger than merged, and shows at most 8 merged branches", () => {
		const merged = Array.from({ length: 12 }, (_, i) => row({ name: `feat/m${i}`, merged: true }));
		const out = withBranchTrees(canvas(), { "ws:acme": [row({ name: "main", kind: "home", parent: null }), row({ name: "feat/open", ahead: 1 }), ...merged] });
		const by = (n: string) => out.nodes.find((x) => x.id === `br:ws:acme:${n}`)!;
		assert.ok(by("main").radius >= 2 && by("main").labelGate <= 0.6);
		assert.ok(by("feat/open").radius >= 1.2 && by("feat/open").labelGate <= 1);
		assert.ok(by("feat/m0").radius < by("feat/open").radius);
		assert.equal(out.nodes.filter((n) => /^br:ws:acme:feat\/m/.test(n.id)).length, 8);
		assert.ok(by("feat/open"));
	});
});

describe("withBranchTrees on a detached HEAD", () => {
	it("hangs branches whose parent is HEAD off a trunk node when no home row is listed", () => {
		const out = withBranchTrees(canvas(), { "ws:acme": [row({ name: "feat/alpha", parent: "HEAD", ahead: 1 }), row({ name: "feat/alpha-t1", kind: "task", parent: "feat/alpha" })] });
		const trunk = out.nodes.find((n) => n.id === "br:ws:acme:acme")!;
		assert.equal(trunk.radius, 2.6);
		assert.ok(out.edges.some((e) => e.from === "br:ws:acme:feat/alpha" && e.to === "br:ws:acme:acme"));
		assert.ok(out.edges.some((e) => e.from === "br:ws:acme:feat/alpha-t1" && e.to === "br:ws:acme:feat/alpha"));
	});
});

describe("withBranchTrees glyphs by what the hub said", () => {
	const glyphs = (ws: { id: string; label: string; kind: "git" | "folder" | "unknown" }[], trees: Record<string, typeof rows>) => {
		const c = canvas();
		c.nodes.push({ ...c.nodes[0]!, id: "dom:acme" }, { ...c.nodes[0]!, id: "dom:docs" });
		return (withBranchTrees(c, trees, ws).glyphs ?? []).map((g) => [g.node, g.icon]);
	};
	it("an unknown workspace with branch rows gets the git glyph and an outline on its trunk", () => {
		assert.deepEqual(glyphs([{ id: "ws:acme", label: "Acme", kind: "unknown" }], { "ws:acme": rows }), [["br:ws:acme:main", "git-branch"]]);
	});
	it("an unknown workspace with no rows, and an explicit git one with no rows, get no glyph", () => {
		assert.deepEqual(glyphs([{ id: "ws:acme", label: "Acme", kind: "unknown" }, { id: "ws:docs", label: "Docs", kind: "git" }], {}), []);
	});
	it("only an explicit folder workspace gets the folder glyph, on dom:", () => {
		assert.deepEqual(glyphs([{ id: "ws:docs", label: "Docs", kind: "folder" }], {}), [["dom:docs", "folder"]]);
	});
});

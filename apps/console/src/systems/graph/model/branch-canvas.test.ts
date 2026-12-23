import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { WorkspaceBranch } from "@wolfpack/protocol";
import { branchNodeTarget, withBranchTrees } from "./branch-canvas.ts";
import type { KbCanvasData } from "./kb-graph-model.ts";

const row = (o: Partial<WorkspaceBranch> & { name: string }): WorkspaceBranch => ({
  kind: "feature",
  parent: "main",
  path: null,
  ahead: 0,
  behind: 0,
  merged: false,
  tip: "abc",
  ...o,
});
const canvas = (): KbCanvasData => ({
  nodes: [
    { id: "work:aBcDeF1", label: "w", color: "#fff", radius: 1, shape: "disc", ring: 0, dim: false, labelGate: 1, blocked: false },
    { id: "fac:acme", label: "Factory", color: "#fff", radius: 1, shape: "disc", ring: 0, dim: false, labelGate: 1, blocked: false },
  ],
  edges: [],
  depEdges: [],
  depSprings: [],
  clusters: [],
  subClusters: [],
  depths: new Map(),
  linkLengths: new Map(),
  featureProgress: new Map(),
  groups: [],
});
const rows = [
  row({ name: "main", kind: "home", parent: null }),
  row({ name: "feat/aBcDeF1-x", ahead: 2, behind: 1, workId: "work-acme-aBcDeF1", thread: "t1" }),
  row({ name: "feat/old", merged: true }),
];

const acme = [{ id: "ws:acme", label: "Acme", kind: "git" as const }];
describe("withBranchTrees", () => {
  it("adds status-coloured branch nodes, linked to the tree and the work node", () => {
    const out = withBranchTrees(canvas(), { "ws:acme": rows, "ws:docs": null }, acme);
    const f = out.nodes.find((n) => n.id === "br:ws:acme:feat/aBcDeF1-x")!;
    assert.equal(f.label, "feat/aBcDeF1-x +2/-1");
    assert.equal(f.color, "#888888"); // no theme to read in tests: tokenHex falls back to grey
    const old = out.nodes.find((n) => n.id === "br:ws:acme:feat/old")!;
    assert.equal(old.shape, "ring");
    assert.equal(old.dim, true);
    assert.ok(out.edges.some((e) => e.from === "facs:acme" && e.to === "br:ws:acme:feat/aBcDeF1-x"));
    assert.ok(out.edges.some((e) => e.from === "br:ws:acme:feat/aBcDeF1-x" && e.to === "work:aBcDeF1"));
    assert.equal(out.nodes.length, 5); // work, factory, Workspace node, feat, old (the home branch is the Workspace node)
  });
});

describe("withBranchTrees work links", () => {
  it("links a branch to its work node when the domain has a hyphen or underscore", () => {
    for (const domain of ["acme-app", "my_dom"]) {
      const c = canvas();
      const out = withBranchTrees(c, {
        "ws:acme": [row({ name: "main", kind: "home", parent: null }), row({ name: "feat/aBcDeF1-x", workId: `work-${domain}-aBcDeF1` })],
      });
      assert.ok(
        out.edges.some((e) => e.from === "br:ws:acme:feat/aBcDeF1-x" && e.to === "work:aBcDeF1"),
        domain,
      );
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
  it("draws open branches larger than merged, and shows at most 8 merged branches", () => {
    const merged = Array.from({ length: 12 }, (_, i) => row({ name: `feat/m${i}`, merged: true }));
    const out = withBranchTrees(canvas(), { "ws:acme": [row({ name: "main", kind: "home", parent: null }), row({ name: "feat/open", ahead: 1 }), ...merged] });
    const by = (n: string) => out.nodes.find((x) => x.id === `br:ws:acme:${n}`)!;
    assert.ok(by("feat/open").radius >= 1.2 && by("feat/open").labelGate <= 1);
    assert.ok(by("feat/m0").radius < by("feat/open").radius);
    assert.equal(out.nodes.filter((n) => /^br:ws:acme:feat\/m/.test(n.id)).length, 8);
    assert.ok(by("feat/open"));
  });
});

describe("withBranchTrees on a detached HEAD", () => {
  it("hangs branches whose parent is HEAD directly off the Workspace node when no home row is listed", () => {
    const out = withBranchTrees(canvas(), {
      "ws:acme": [row({ name: "feat/alpha", parent: "HEAD", ahead: 1 }), row({ name: "feat/alpha-t1", kind: "task", parent: "feat/alpha" })],
    });
    assert.equal(
      out.nodes.some((n) => n.id === "br:ws:acme:acme"),
      false,
    );
    assert.ok(out.edges.some((e) => e.from === "facs:acme" && e.to === "br:ws:acme:feat/alpha"));
    assert.ok(out.edges.some((e) => e.from === "br:ws:acme:feat/alpha" && e.to === "br:ws:acme:feat/alpha-t1"));
  });
});

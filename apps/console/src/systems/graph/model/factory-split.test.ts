/**
 * The Factory split (work-wolfpack-31ef7Ct): fac:<d> has two children, a Work Items node (`facw:<d>`) the work-item tree hangs off and a
 * Workspace node (`facs:<d>`) the branch tree hangs off. The Workspace node carries the workspace glyph; there is no ws outline.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { WorkspaceBranch } from "@wolfpack/protocol";
import { branchNodeTarget, withBranchTrees } from "./branch-canvas.ts";
import { createGraphSimulation } from "./force-sim.ts";
import { incrementalLayout } from "./settle.ts";
import { resolvePositions } from "./graph-persistence.ts";
import { buildLabelTree, eligibleAt } from "./label-lod.ts";
import { toCanvasData } from "./kb-graph-model.ts";
import type { KbGraph, KbGraphNode } from "./kb-types.ts";

const node = (n: Partial<KbGraphNode> & Pick<KbGraphNode, "id" | "kind">): KbGraphNode => ({ label: n.id, depth: 1, domain: "acme", ...n });
const graph = (): KbGraph =>
  ({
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
  }) as unknown as KbGraph;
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
const rows = [row({ name: "main", kind: "home", parent: null }), row({ name: "feat/x" })];
const build = (kind: "git" | "folder" | "unknown", tree: readonly WorkspaceBranch[] | null) =>
  withBranchTrees(toCanvasData(graph(), { groupBy: "domain" }), { "ws:acme": tree }, [{ id: "ws:acme", label: "Acme", kind }]);
const has = (c: { edges: { from: string; to: string }[] }, a: string, b: string) => c.edges.some((e) => e.from === a && e.to === b);

describe("Factory split", () => {
  it("fac has two children; work hangs off Work Items, the branches directly off Workspace (no trunk node)", () => {
    const c = build("git", rows);
    const kids = c.edges
      .filter((e) => e.from === "fac:acme")
      .map((e) => e.to)
      .sort();
    assert.deepEqual(kids, ["facs:acme", "facw:acme"]);
    assert.ok(has(c, "facw:acme", "work:alpha01") && !has(c, "fac:acme", "work:alpha01"));
    assert.ok(has(c, "work:alpha01", "work:beta002"));
    assert.ok(has(c, "facs:acme", "br:ws:acme:feat/x"));
    assert.equal(
      c.nodes.some((n) => n.id === "br:ws:acme:main"),
      false,
    );
    assert.deepEqual(c.depEdges, [{ from: "work:alpha01", to: "work:beta002" }]);
  });

  it("the Factory sub-halo includes both new nodes and the work tree", () => {
    const c = build("git", rows);
    assert.deepEqual([...c.subClusters.find((s) => s.id === "fac:acme")!.members].sort(), [
      "fac:acme",
      "facs:acme",
      "facw:acme",
      "work:alpha01",
      "work:beta002",
    ]);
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
    assert.equal(
      c.glyphs?.some((g) => g.node === "facs:acme"),
      false,
    );
  });

  it("emits no ws outline group", () => {
    assert.equal(
      build("git", rows).groups.some((g) => g.id.startsWith("ws:")),
      false,
    );
  });

  it("lists the workspace tree (Workspace node plus branches) for the live lean", () => {
    const t = build("git", rows).wsTrees ?? [];
    assert.deepEqual(
      t.map((w) => w.id),
      ["ws:acme"],
    );
    assert.deepEqual([...t[0]!.members].sort(), ["br:ws:acme:feat/x", "facs:acme"]);
  });
});

describe("Factory split labels", () => {
  it("labels Work Items and the workspace at the Factory's label level, with the workspace's own name", () => {
    const c = build("git", rows);
    const label = (id: string) => c.nodes.find((n) => n.id === id)!.label;
    assert.equal(label("facw:acme"), "Work Items");
    assert.equal(label("facs:acme"), "Acme");
    const tree = buildLabelTree(
      c.nodes.map((n) => n.id),
      c.edges,
      c.depths,
    );
    assert.equal(tree.get("facw:acme")!.level, tree.get("fac:acme")!.level);
    assert.equal(tree.get("facs:acme")!.level, tree.get("fac:acme")!.level);
  });

  it("shows both labels at the zoom where the Factory's own label shows, and leaves work labels' gate as before", () => {
    const c = build("git", rows);
    const tree = buildLabelTree(
      c.nodes.map((n) => n.id),
      c.edges,
      c.depths,
    );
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
    const saved = new Map([
      ["dom:acme", { x: 0, y: 0 }],
      ["fac:acme", { x: 500, y: 300 }],
      ["work:alpha01", { x: 560, y: 340 }],
      ["work:beta002", { x: 600, y: 380 }],
    ]);
    const out = resolvePositions(c.nodes, c.edges, saved).positions;
    for (const [id, p] of saved) assert.deepEqual(out.get(id), p);
    const near = (id: string, at: { x: number; y: number }, max: number) => {
      const p = out.get(id)!;
      assert.ok(Math.hypot(p.x - at.x, p.y - at.y) < max, `${id} at ${p.x},${p.y}`);
    };
    near("facw:acme", saved.get("fac:acme")!, 400);
  });
});

describe("The Workspace layer takes no part in the layout", () => {
  const layout = (c: ReturnType<typeof withBranchTrees>) =>
    incrementalLayout(c.nodes, c.edges, new Map(), {
      clusters: c.clusters,
      linkLengths: c.linkLengths,
      depSprings: { edges: c.depSprings },
      depthAnchor: { mode: "radial", strength: 0.1, spacing: 200, depths: c.depths },
    });

  it("lays out no facs:/br: node and leaves every other node where it was without the workspace (same seed)", () => {
    const plain = toCanvasData(graph(), { groupBy: "domain" });
    const withWs = withBranchTrees(toCanvasData(graph(), { groupBy: "domain" }), { "ws:acme": rows }, [{ id: "ws:acme", label: "Acme", kind: "git" }]);
    assert.ok(withWs.nodes.some((n) => n.id === "facs:acme") && withWs.nodes.some((n) => n.id.startsWith("br:")));
    const a = layout(plain);
    const b = layout(withWs);
    assert.deepEqual(
      [...b.keys()].filter((id) => /^(facs|br):/.test(id)),
      [],
    );
    for (const n of plain.nodes) assert.deepEqual(b.get(n.id), a.get(n.id), n.id);
  });

  it("builds a sim without facs:/br: nodes or links", () => {
    const nodes = ["fac:a", "facw:a", "facs:a", "br:ws:a:x", "w0"].map((id, i) => ({ id, x: i, y: 0 }));
    const edges = [
      { from: "fac:a", to: "facw:a" },
      { from: "fac:a", to: "facs:a" },
      { from: "facs:a", to: "br:ws:a:x" },
      { from: "facw:a", to: "w0" },
    ];
    const sim = createGraphSimulation(nodes, edges);
    assert.deepEqual(
      sim.nodes().map((n) => n.id),
      ["fac:a", "facw:a", "w0"],
    );
    const link = sim.force("link") as unknown as { links(): Array<{ source: { id: string }; target: { id: string } }> };
    assert.equal(link.links().length, 2);
    sim.alpha(1);
    for (let i = 0; i < 50; i++) sim.tick();
    assert.deepEqual(
      [nodes[2], nodes[3]].map((n) => [n!.x, n!.y]),
      [
        [2, 0],
        [3, 0],
      ],
    );
  });
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { PackGraph, WorkspaceBranch } from "@wolfpack/protocol";
import { adaptGraph } from "../api/adapter.ts";
import { withBranchTrees } from "./branch-canvas.ts";
import { toCanvasData } from "./kb-graph-model.ts";
import type { KbGraph } from "./kb-types.ts";

const load = <T>(f: string): T => JSON.parse(readFileSync(new URL(`./__fixtures__/graph-sample/${f}`, import.meta.url), "utf8")) as T;
const kb = load<KbGraph>("kbg.json");
const sample = load<PackGraph>("pg.json");
/** The sample workspaces are folders; mark them git so their branch trees are drawn. */
const pack = { ...sample, nodes: sample.nodes.map((n) => (n.kind === "workspace" ? { ...n, counts: { ...n.counts, git: 1 } } : n)) } as PackGraph;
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
const branches = Object.fromEntries(
  ["acme", "alpha", "beta", "gamma"].map((d) => [`ws:${d}`, [row({ name: "main", kind: "home", parent: null }), row({ name: "feat/x" })]]),
);

describe("workspace nodes on a real-shape graph", () => {
  for (const groupBy of ["domain", "section"] as const) {
    it(`hangs 4 branch trees off 4 Workspace nodes and draws no outline (groupBy ${groupBy})`, () => {
      const data = adaptGraph(kb, pack);
      const canvas = withBranchTrees(toCanvasData(data.kb, { groupBy }), branches, data.workspaces);
      assert.equal(
        canvas.groups.some((g) => g.id.startsWith("ws:")),
        false,
      );
      assert.deepEqual((canvas.wsTrees ?? []).map((t) => t.id).sort(), ["ws:acme", "ws:alpha", "ws:beta", "ws:gamma"]);
      for (const t of canvas.wsTrees ?? []) {
        const d = t.id.slice(3);
        assert.ok(
          canvas.edges.some((e) => e.from === `fac:${d}` && e.to === `facs:${d}`),
          t.id,
        );
        assert.ok(
          canvas.edges.some((e) => e.from === `facs:${d}` && e.to === `br:${t.id}:feat/x`),
          t.id,
        );
        assert.ok(t.members.includes(`br:${t.id}:feat/x`), t.id);
      }
    });
  }
});

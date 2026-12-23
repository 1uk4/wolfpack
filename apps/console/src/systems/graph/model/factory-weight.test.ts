/** The Factory is a heavy hub (work-wolfpack-31ef7Ct): its two children stay close after a full settle, and it sits from its domain like a first-level section, however big the work tree. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { WorkspaceBranch } from "@wolfpack/protocol";
import { withBranchTrees } from "./branch-canvas.ts";
import { FACTORY_TUNING_DEFAULT, FACTORY_TUNING_KEY, getFactoryTuning, resetFactoryTuning, sanitizeFactoryTuning, setFactoryTuning } from "./factory-tuning.ts";
import { nodeStyle, toCanvasData } from "./kb-graph-model.ts";
import { createGraphSimulation, factoryRests } from "./force-sim.ts";
import { incrementalLayout } from "./settle.ts";
import type { KbGraph, KbGraphNode } from "./kb-types.ts";

const node = (n: Partial<KbGraphNode> & Pick<KbGraphNode, "id" | "kind">): KbGraphNode => ({ label: n.id, depth: 1, domain: "acme", ...n });
const row = (name: string, o: Partial<WorkspaceBranch> = {}): WorkspaceBranch => ({
  name,
  kind: "feature",
  parent: "main",
  path: null,
  ahead: 0,
  behind: 0,
  merged: false,
  tip: "abc",
  ...o,
});

describe("Factory weight", () => {
  it("keeps Work Items, Workspace and the domain within reach of the Factory with a big work tree", () => {
    const nodes: KbGraphNode[] = [
      node({ id: "dom:acme", kind: "domain" }),
      node({ id: "dom:beta", kind: "domain", domain: "beta" }),
      node({ id: "fac:acme", kind: "factory" }),
    ];
    const edges: Array<{ source: string; target: string; kind: string }> = [{ source: "dom:acme", target: "fac:acme", kind: "hierarchy" }];
    for (let f = 0; f < 6; f++) {
      nodes.push(node({ id: `work:f${f}`, kind: "work", stage: "doing" }));
      edges.push({ source: "fac:acme", target: `work:f${f}`, kind: "hierarchy" });
      for (let t = 0; t < 25; t++) {
        nodes.push(node({ id: `work:f${f}t${t}`, kind: "work", stage: "doing" }));
        edges.push({ source: `work:f${f}`, target: `work:f${f}t${t}`, kind: "hierarchy" });
      }
    }
    // A first-level section of comparable size: the Factory must weigh the same against the domain.
    nodes.push(node({ id: "sec:acme-s", kind: "section", depth: 1 }));
    edges.push({ source: "dom:acme", target: "sec:acme-s", kind: "hierarchy" });
    for (let e = 0; e < 25; e++) {
      nodes.push(node({ id: `ent:acme-e${e}`, kind: "entry", depth: 2, sectionId: "acme-s" }));
      edges.push({ source: "sec:acme-s", target: `ent:acme-e${e}`, kind: "hierarchy" });
    }
    const g = {
      domains: [
        { name: "acme", label: "Acme" },
        { name: "beta", label: "Beta" },
      ],
      nodes,
      edges,
    } as unknown as KbGraph;
    const branches = [row("main", { kind: "home", parent: null }), ...Array.from({ length: 8 }, (_, i) => row(`feat/g${i}`))];
    const c = withBranchTrees(toCanvasData(g, { groupBy: "domain" }), { "ws:acme": branches }, [{ id: "ws:acme", label: "Acme", kind: "git" }]);
    const out = incrementalLayout(c.nodes, c.edges, new Map(), {
      clusters: c.clusters,
      linkLengths: c.linkLengths,
      depSprings: { edges: c.depSprings },
      depthAnchor: { mode: "radial", strength: 0.1, spacing: 200, depths: c.depths },
    });
    const d = (a: string, b: string) => Math.hypot(out.get(a)!.x - out.get(b)!.x, out.get(a)!.y - out.get(b)!.y);
    const m = { domSec: d("dom:acme", "sec:acme-s"), domFac: d("dom:acme", "fac:acme"), facW: d("fac:acme", "facw:acme") };
    assert.ok(m.facW < 480, `fac→facw ${Math.round(m.facW)}`);
    const ratio = m.domFac / m.domSec;
    assert.ok(ratio > 0.4 && ratio < 0.65, `dom→fac ${Math.round(m.domFac)} is half a first-level section, dom→sec ${Math.round(m.domSec)}`);
  });

  it("gives the domain → Factory link half the rest length and the same strength as a first-level section's link", () => {
    const ids = ["dom:acme", "fac:acme", "facw:acme", "facs:acme", "sec:acme-s", "ent:acme-e0", "ent:acme-e1"];
    const nodes = ids.map((id) => ({ id }));
    const edges = [
      { from: "dom:acme", to: "fac:acme" },
      { from: "fac:acme", to: "facw:acme" },
      { from: "fac:acme", to: "facs:acme" },
      { from: "dom:acme", to: "sec:acme-s" },
      { from: "sec:acme-s", to: "ent:acme-e0" },
      { from: "sec:acme-s", to: "ent:acme-e1" },
    ];
    const sim = createGraphSimulation(nodes, edges);
    const link = sim.force("link") as unknown as {
      links(): Array<{ source: { id: string }; target: { id: string } }>;
      distance(): (l: unknown, i: number, all: unknown[]) => number;
      strength(): (l: unknown, i: number, all: unknown[]) => number;
    };
    const all = link.links();
    const find = (a: string, b: string) => all.findIndex((l) => l.source.id === a && l.target.id === b);
    const fac = find("dom:acme", "fac:acme");
    const sec = find("dom:acme", "sec:acme-s");
    assert.equal(link.distance()(all[fac], fac, all) * 2, link.distance()(all[sec], sec, all), "half the rest length");
    assert.equal(link.strength()(all[fac], fac, all), link.strength()(all[sec], sec, all), "strength");
  });

  it("splits a first-level section's rest length between Domain → Factory and Factory → Work Items, whatever the subtree weighs", () => {
    const build = (works: number) => {
      const ids = ["fac:a", "facw:a", ...Array.from({ length: works }, (_, i) => `w${i}`)];
      const edges = [{ from: "fac:a", to: "facw:a" }, ...ids.filter((n) => n.startsWith("w")).map((n) => ({ from: "facw:a", to: n }))];
      const nodes = ids.map((id) => ({ id }));
      const sim = createGraphSimulation(nodes, edges);
      const link = sim.force("link") as unknown as {
        links(): Array<{ source: { id: string }; target: { id: string } }>;
        distance(): (l: unknown, i: number, all: unknown[]) => number;
      };
      const all = link.links();
      const at = (b: string) => {
        const i = all.findIndex((l) => l.target.id === b && l.source.id === "fac:a");
        return link.distance()(all[i], i, all);
      };
      return { rests: factoryRests(nodes, edges), w: at("facw:a") };
    };
    const small = build(4);
    const big = build(16);
    // The subtree weights (40 + 14·sqrt(descendants): 4 → 68, 16 → 96) still size the ring hold; the link itself is the half-section rest.
    assert.equal(small.rests.get("facw:a"), 68);
    assert.equal(big.rests.get("facw:a"), 96);
    assert.deepEqual([small.w, big.w], [20, 20]); // half of the plain 40 a section link gets
  });

  it("weighs the Factory like a first-level section: same drawn size, while its child link pulls at full strength rather than degree-split", () => {
    assert.equal(nodeStyle({ kind: "factory" }).radius, nodeStyle({ kind: "section" }).radius);
    // A Factory and a section, each under its domain with two children of equal weight (3 neighbours each).
    const nodes = ["dom:a", "fac:a", "facw:a", "x0", "sec:a-s", "ent:a-1", "ent:a-2", ...[0, 1, 2, 3].flatMap((i) => [`w${i}`, `e${i}`])].map((id) => ({ id }));
    const edges = [
      { from: "dom:a", to: "fac:a" },
      { from: "fac:a", to: "facw:a" },
      { from: "fac:a", to: "x0" },
      { from: "dom:a", to: "sec:a-s" },
      { from: "sec:a-s", to: "ent:a-1" },
      { from: "sec:a-s", to: "ent:a-2" },
      ...[0, 1].map((i) => ({ from: "facw:a", to: `w${i}` })),
      ...[0, 1].map((i) => ({ from: "ent:a-1", to: `w${i + 2}` })),
      ...[0, 1].map((i) => ({ from: "ent:a-2", to: `e${i + 2}` })),
    ];
    const link = createGraphSimulation(nodes, edges).force("link") as unknown as {
      links(): Array<{ source: { id: string }; target: { id: string } }>;
      strength(): (l: unknown, i: number, all: unknown[]) => number;
    };
    const all = link.links();
    const str = (a: string, b: string) => {
      const i = all.findIndex((l) => l.source.id === a && l.target.id === b);
      return link.strength()(all[i], i, all);
    };
    const f = str("fac:a", "facw:a");
    const sec = str("sec:a-s", "ent:a-1");
    assert.ok(f > sec * 2, `fac→child strength ${f} should be full, section child ${sec} degree-split`);
  });

  it("pulls every work item to its Factory at the same strength, however many other edges the item has", () => {
    const nodes = ["fac:a", "facw:a", "work:1", "work:2", "work:3", "work:x", "work:y"].map((id) => ({ id }));
    const edges = [
      { from: "fac:a", to: "facw:a" },
      ...["work:1", "work:2", "work:3"].map((to) => ({ from: "facw:a", to })),
      { from: "work:1", to: "work:x" },
      { from: "work:1", to: "work:y" },
    ];
    const link = createGraphSimulation(nodes, edges).force("link") as unknown as {
      links(): Array<{ source: { id: string }; target: { id: string } }>;
      strength(): (l: unknown, i: number, all: unknown[]) => number;
    };
    const all = link.links();
    const str = (a: string, b: string) => {
      const i = all.findIndex((l) => l.source.id === a && l.target.id === b);
      return link.strength()(all[i], i, all);
    };
    assert.equal(str("facw:a", "work:1"), str("facw:a", "work:2"));
    assert.equal(str("facw:a", "work:1"), str("facw:a", "work:3"));
  });

  // TEMP factory tuning: remove after values are chosen (work-wolfpack-YP16nuz)
  it("temp factory tuning reaches the sim (link lengths, charge) and is stored only under its own key", () => {
    const nodes = ["fac:a", "facw:a", "facs:a", "w0", "e0"].map((id) => ({ id }));
    const edges = [
      { from: "fac:a", to: "facw:a" },
      { from: "fac:a", to: "facs:a" },
      { from: "facw:a", to: "w0" },
      { from: "facs:a", to: "e0" },
    ];
    const probe = (ft: ReturnType<typeof sanitizeFactoryTuning>) => {
      const sim = createGraphSimulation(
        nodes.map((n) => ({ ...n })),
        edges,
        { factoryTuning: ft },
      );
      const link = sim.force("link") as unknown as {
        links(): Array<{ source: { id: string }; target: { id: string } }>;
        distance(): (l: unknown, i: number, all: unknown[]) => number;
      };
      const all = link.links();
      const len = (b: string) => {
        const i = all.findIndex((l) => l.target.id === b && l.source.id === "fac:a");
        return link.distance()(all[i], i, all);
      };
      const charge = (sim.force("charge") as unknown as { strength(): (n: { id: string }) => number }).strength();
      return { w: len("facw:a"), facCharge: charge({ id: "fac:a" }) };
    };
    const base = probe(FACTORY_TUNING_DEFAULT);
    const tuned = probe(sanitizeFactoryTuning({ workLen: 2, charge: 3, weight: 2 }));
    assert.equal(tuned.w, base.w * 2);
    assert.equal(tuned.facCharge, base.facCharge * 6);
    const written: string[] = [];
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: () => null,
      setItem: (k: string) => written.push(k),
      removeItem: (k: string) => written.push(k),
    };
    setFactoryTuning({ workLen: 2 });
    resetFactoryTuning();
    assert.deepEqual([...new Set(written)], [FACTORY_TUNING_KEY]);
    assert.deepEqual(getFactoryTuning(), FACTORY_TUNING_DEFAULT);
  });
});

/** The Factory is a heavy hub (work-wolfpack-31ef7Ct): its two children stay close after a full settle, and it sits from its domain like a first-level section, however big the work tree. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { WorkspaceBranch } from "@wolfpack/protocol";
import { withBranchTrees } from "../../../src/systems/graph/model/branch-canvas.ts";
import { FACTORY_TUNING_DEFAULT, FACTORY_TUNING_KEY, getFactoryTuning, resetFactoryTuning, sanitizeFactoryTuning, setFactoryTuning } from "../../../src/systems/graph/model/factory-tuning.ts";
import { nodeStyle, toCanvasData } from "../../../src/systems/graph/model/kb-graph-model.ts";
import { createGraphSimulation, factoryRests } from "../../../src/systems/graph/model/force-sim.ts";
import { incrementalLayout } from "../../../src/systems/graph/model/settle.ts";
import type { KbGraph, KbGraphNode } from "../../../src/systems/graph/model/kb-types.ts";

const node = (n: Partial<KbGraphNode> & Pick<KbGraphNode, "id" | "kind">): KbGraphNode => ({ label: n.id, depth: 1, domain: "acme", ...n });
const row = (name: string, o: Partial<WorkspaceBranch> = {}): WorkspaceBranch => ({ name, kind: "feature", parent: "main", path: null, ahead: 0, behind: 0, merged: false, tip: "abc", ...o });

describe("Factory weight", () => {
	it("keeps Work Items, Workspace and the domain within reach of the Factory with a big work tree", () => {
		const nodes: KbGraphNode[] = [node({ id: "dom:acme", kind: "domain" }), node({ id: "dom:beta", kind: "domain", domain: "beta" }), node({ id: "fac:acme", kind: "factory" })];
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
		const g = { domains: [{ name: "acme", label: "Acme" }, { name: "beta", label: "Beta" }], nodes, edges } as unknown as KbGraph;
		const branches = [row("main", { kind: "home", parent: null }), ...Array.from({ length: 8 }, (_, i) => row(`feat/g${i}`))];
		const c = withBranchTrees(toCanvasData(g, { groupBy: "domain" }), { "ws:acme": branches }, [{ id: "ws:acme", label: "Acme", kind: "git" }]);
		const out = incrementalLayout(c.nodes, c.edges, new Map(), { clusters: c.clusters, linkLengths: c.linkLengths, depSprings: { edges: c.depSprings }, depthAnchor: { mode: "radial", strength: 0.1, spacing: 200, depths: c.depths } });
		const d = (a: string, b: string) => Math.hypot(out.get(a)!.x - out.get(b)!.x, out.get(a)!.y - out.get(b)!.y);
		const m = { domSec: d("dom:acme", "sec:acme-s"), domFac: d("dom:acme", "fac:acme"), facW: d("fac:acme", "facw:acme"), facS: d("fac:acme", "facs:acme"), sBr: d("facs:acme", "br:ws:acme:feat/g0") };
		assert.ok(m.facW < 480, `fac→facw ${Math.round(m.facW)}`);
		assert.ok(m.facS < 480, `fac→facs ${Math.round(m.facS)}`);
		const ratio = m.domFac / m.domSec;
		assert.ok(ratio > 0.75 && ratio < 1.33, `dom→fac ${Math.round(m.domFac)} weighs like a first-level section, dom→sec ${Math.round(m.domSec)}`);
	});

	it("gives the domain → Factory link the same rest length and strength as a first-level section's link", () => {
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
		const link = sim.force("link") as unknown as { links(): Array<{ source: { id: string }; target: { id: string } }>; distance(): (l: unknown, i: number, all: unknown[]) => number; strength(): (l: unknown, i: number, all: unknown[]) => number };
		const all = link.links();
		const find = (a: string, b: string) => all.findIndex((l) => l.source.id === a && l.target.id === b);
		const fac = find("dom:acme", "fac:acme");
		const sec = find("dom:acme", "sec:acme-s");
		assert.equal(link.distance()(all[fac], fac, all), link.distance()(all[sec], sec, all), "rest length");
		assert.equal(link.strength()(all[fac], fac, all), link.strength()(all[sec], sec, all), "strength");
	});

	it("sizes the Factory's child links from their subtree weight, like a work link (no constant distance)", () => {
		const build = (works: number, branches: number) => {
			const ids = ["fac:a", "facw:a", "facs:a", ...Array.from({ length: works }, (_, i) => `w${i}`), ...Array.from({ length: branches }, (_, i) => `br:${i}`)];
			const edges = [{ from: "fac:a", to: "facw:a" }, { from: "fac:a", to: "facs:a" }, ...ids.filter((n) => n.startsWith("w")).map((n) => ({ from: "facw:a", to: n })), ...ids.filter((n) => n.startsWith("br:")).map((n) => ({ from: "facs:a", to: n }))];
			const nodes = ids.map((id) => ({ id }));
			const sim = createGraphSimulation(nodes, edges);
			const link = sim.force("link") as unknown as { links(): Array<{ source: { id: string }; target: { id: string } }>; distance(): (l: unknown, i: number, all: unknown[]) => number };
			const all = link.links();
			const at = (b: string) => { const i = all.findIndex((l) => l.target.id === b && l.source.id === "fac:a"); return link.distance()(all[i], i, all); };
			return { rests: factoryRests(nodes, edges), w: at("facw:a"), s: at("facs:a") };
		};
		const small = build(4, 4);
		const big = build(16, 4);
		// 40 + 14·sqrt(descendants), the work-link rule: 4 → 68, 16 → 96; the link force uses exactly these.
		assert.deepEqual([small.rests.get("facw:a"), small.rests.get("facs:a")], [68, 68]);
		assert.equal(big.rests.get("facw:a"), 96);
		assert.deepEqual([big.w, big.s], [96, 68]);
	});

	it("weighs the Factory like a first-level section: same drawn size, and its child links take the same degree-split strength", () => {
		assert.equal(nodeStyle({ kind: "factory" }).radius, nodeStyle({ kind: "section" }).radius);
		// A Factory and a section, each under its domain with two children of equal weight (3 neighbours each).
		const nodes = ["dom:a", "fac:a", "facw:a", "facs:a", "sec:a-s", "ent:a-1", "ent:a-2", ...[0, 1, 2, 3].flatMap((i) => [`w${i}`, `e${i}`])].map((id) => ({ id }));
		const edges = [
			{ from: "dom:a", to: "fac:a" }, { from: "fac:a", to: "facw:a" }, { from: "fac:a", to: "facs:a" },
			{ from: "dom:a", to: "sec:a-s" }, { from: "sec:a-s", to: "ent:a-1" }, { from: "sec:a-s", to: "ent:a-2" },
			...[0, 1].map((i) => ({ from: "facw:a", to: `w${i}` })), ...[0, 1].map((i) => ({ from: "facs:a", to: `e${i}` })),
			...[0, 1].map((i) => ({ from: "ent:a-1", to: `w${i + 2}` })), ...[0, 1].map((i) => ({ from: "ent:a-2", to: `e${i + 2}` })),
		];
		const link = createGraphSimulation(nodes, edges).force("link") as unknown as { links(): Array<{ source: { id: string }; target: { id: string } }>; strength(): (l: unknown, i: number, all: unknown[]) => number };
		const all = link.links();
		const str = (a: string, b: string) => { const i = all.findIndex((l) => l.source.id === a && l.target.id === b); return link.strength()(all[i], i, all); };
		const f = str("fac:a", "facw:a");
		const sec = str("sec:a-s", "ent:a-1");
		assert.ok(Math.abs(f - sec) / sec < 0.1, `fac→child strength ${f} vs sec→child ${sec}`);
	});

	// TEMP factory tuning: remove after values are chosen (work-wolfpack-YP16nuz)
	it("temp factory tuning reaches the sim (link lengths, charge) and is stored only under its own key", () => {
		const nodes = ["fac:a", "facw:a", "facs:a", "w0", "e0"].map((id) => ({ id }));
		const edges = [{ from: "fac:a", to: "facw:a" }, { from: "fac:a", to: "facs:a" }, { from: "facw:a", to: "w0" }, { from: "facs:a", to: "e0" }];
		const probe = (ft: ReturnType<typeof sanitizeFactoryTuning>) => {
			const sim = createGraphSimulation(nodes.map((n) => ({ ...n })), edges, { factoryTuning: ft });
			const link = sim.force("link") as unknown as { links(): Array<{ source: { id: string }; target: { id: string } }>; distance(): (l: unknown, i: number, all: unknown[]) => number };
			const all = link.links();
			const len = (b: string) => { const i = all.findIndex((l) => l.target.id === b && l.source.id === "fac:a"); return link.distance()(all[i], i, all); };
			const charge = (sim.force("charge") as unknown as { strength(): (n: { id: string }) => number }).strength();
			return { w: len("facw:a"), s: len("facs:a"), facCharge: charge({ id: "fac:a" }), workCharge: charge({ id: "w0" }), wsCharge: charge({ id: "e0" }) };
		};
		const base = probe(FACTORY_TUNING_DEFAULT);
		const tuned = probe(sanitizeFactoryTuning({ workLen: 2, wsLen: 0.5, charge: 3, weight: 2, interact: 0.5 }));
		assert.equal(tuned.w, base.w * 2);
		assert.equal(tuned.s, base.s * 0.5);
		assert.equal(tuned.facCharge, base.facCharge * 6);
		assert.equal(tuned.workCharge, base.workCharge * 0.5);
		assert.equal(tuned.wsCharge, base.wsCharge);
		const written: string[] = [];
		(globalThis as { localStorage?: unknown }).localStorage = { getItem: () => null, setItem: (k: string) => written.push(k), removeItem: (k: string) => written.push(k) };
		setFactoryTuning({ apart: 2 });
		resetFactoryTuning();
		assert.deepEqual([...new Set(written)], [FACTORY_TUNING_KEY]);
		assert.deepEqual(getFactoryTuning(), FACTORY_TUNING_DEFAULT);
	});
});

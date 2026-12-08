import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PackGraph } from "@wolfpack/protocol";
import { adaptGraph, mapNodeId } from "../../../src/systems/graph/api/adapter.ts";
import type { KbGraph } from "../../../src/systems/graph/model/kb-types.ts";
import { nodeHref } from "../../../src/systems/graph/model/links.ts";
import workSystem from "../../../src/systems/work/index.ts";
import knowledgeSystem from "../../../src/systems/knowledge/index.ts";

// A real-shaped pair: the KB graph names a work node work:<id>, the pack graph work:<work-domain-id>.
const kb = {
	nodes: [
		{ id: "dom:wolfpack", kind: "domain", label: "wolfpack", depth: 0, domain: "wolfpack" },
		{ id: "ent:kb-wolfpack-ea5bM7T", kind: "entry", label: "Keys", depth: 2, domain: "wolfpack" },
		{ id: "work:P6KUdPl", kind: "work", label: "graph port", depth: 3, domain: "wolfpack", stage: "doing" },
	],
	edges: [], layers: { archivedWork: false, denTopics: false }, domain: null, domains: [], generated: "2026-12-03T00:00:00Z",
} as unknown as KbGraph;
const pack: PackGraph = {
	v: 1, pack: "p", at: 1,
	nodes: [
		{ id: "hub", kind: "hub", label: "hub" },
		{ id: "mach:mac", kind: "machine", label: "the-mac" },
		{ id: "wolf:howler", kind: "wolf", label: "howler" },
		{ id: "ws:wolfpack", kind: "workspace", label: "wolfpack" },
		{ id: "thr:howler/chat-1", kind: "thread", label: "graph port" },
		{ id: "thr:howler/chat-2", kind: "thread", label: "gone" },
		{ id: "work:work-wolfpack-P6KUdPl", kind: "work-item", label: "graph port" },
	],
	edges: [
		{ from: "mach:mac", to: "wolf:howler", kind: "hosts" },
		{ from: "wolf:howler", to: "ws:wolfpack", kind: "in" },
		{ from: "wolf:howler", to: "thr:howler/chat-1", kind: "runs" },
		{ from: "wolf:howler", to: "thr:howler/chat-2", kind: "runs" },
		{ from: "thr:howler/chat-1", to: "work:work-wolfpack-P6KUdPl", kind: "bound-to" },
		{ from: "thr:howler/chat-2", to: "work:work-wolfpack-Zzzzzzz", kind: "bound-to" },
	],
};

describe("graph adapter", () => {
	it("maps a pack work node id (full id) to the map's work:<id> node, and drops one the map does not have", () => {
		const has = (id: string) => kb.nodes.some((n) => n.id === id);
		assert.equal(mapNodeId("work:work-wolfpack-P6KUdPl", has), "work:P6KUdPl");
		assert.equal(mapNodeId("ent:kb-wolfpack-ea5bM7T", has), "ent:kb-wolfpack-ea5bM7T");
		assert.equal(mapNodeId("work:work-wolfpack-Zzzzzzz", has), null);
	});

	it("lists wolves with their machine and workspaces, and threads with the map node they are bound to", () => {
		const d = adaptGraph(kb, pack);
		assert.deepEqual(d.wolves, [{ name: "howler", machine: "the-mac", workspaces: ["wolfpack"] }]);
		assert.deepEqual(d.threads, [
			{ id: "howler/chat-1", wolf: "howler", label: "graph port", workNode: "work:P6KUdPl", workspace: null },
			{ id: "howler/chat-2", wolf: "howler", label: "gone", workNode: null, workspace: null },
		]);
	});

	it("without a pack graph the map still comes back, with no wolves", () => {
		const d = adaptGraph(kb, null);
		assert.equal(d.kb, kb);
		assert.deepEqual([d.wolves, d.threads], [[], []]);
	});
});

describe("node links", () => {
	it("a work node opens its work item and an entry node its entry, at the work and knowledge systems' routes", () => {
		assert.equal(nodeHref(kb.nodes[2]!), "#/work?id=work-wolfpack-P6KUdPl");
		assert.equal(nodeHref(kb.nodes[1]!), "#/kb/entry?id=kb-wolfpack-ea5bM7T");
		assert.equal(nodeHref(kb.nodes[0]!), null);
	});
	it("those hrefs are what the two systems' own link helpers build", () => {
		assert.equal(nodeHref(kb.nodes[2]!), workSystem.links.item("work-wolfpack-P6KUdPl"));
		assert.equal(nodeHref(kb.nodes[1]!), knowledgeSystem.links.entry("kb-wolfpack-ea5bM7T"));
	});
});

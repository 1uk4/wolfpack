import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LIVE_TUNING } from "../../../src/systems/graph/model/live/live-tuning.ts";
import { easeOffset, pulledNodes, workingThreads, workspaceGoals } from "../../../src/systems/graph/model/live/workspace-pull.ts";

const T = { ...LIVE_TUNING, wsPull: 0.5, wsEaseSec: 1 };
const rest = [{ id: "ws:wolfpack", centre: { x: 0, y: 0 } }, { id: "ws:spot", centre: { x: 1000, y: 0 } }];

describe("workspace bubble pull", () => {
	it("pulls a workspace toward the centroid of its working wolves, others stay put", () => {
		const g = workspaceGoals(rest, [{ workspaces: ["wolfpack"], pos: { x: 100, y: 0 } }, { workspaces: ["wolfpack"], pos: { x: 100, y: 200 } }], T, false);
		assert.deepEqual(g.get("ws:wolfpack"), { x: 50, y: 50 });
		assert.equal(g.has("ws:spot"), false);
	});

	it("has no goal when nobody works, or when motion is off", () => {
		assert.equal(workspaceGoals(rest, [], T, false).size, 0);
		assert.equal(workspaceGoals(rest, [{ workspaces: ["wolfpack"], pos: { x: 100, y: 0 } }], T, true).size, 0);
	});

	it("eases to the goal and back to zero", () => {
		let o = { x: 0, y: 0 };
		for (let i = 0; i < 300; i++) o = easeOffset(o, { x: 50, y: 0 }, 0.016, T);
		assert.ok(Math.abs(o.x - 50) < 0.5 && o.y === 0);
		for (let i = 0; i < 300; i++) o = easeOffset(o, { x: 0, y: 0 }, 0.016, T);
		assert.ok(Math.abs(o.x) < 0.5);
	});
});

describe("what a workspace pull moves", () => {
	it("moves the Workspace node and its branch nodes, never work, KB, the Factory or the dom: node", () => {
		const tree = { id: "ws:acme", members: ["facs:acme", "br:ws:acme:main", "br:ws:acme:feat/x"] };
		assert.deepEqual(pulledNodes(tree, ["work:A1", "dom:acme", "fac:acme", "facs:acme", "br:ws:acme:main", "br:ws:acme:feat/x", "br:ws:other:main"]), ["facs:acme", "br:ws:acme:main", "br:ws:acme:feat/x"]);
		assert.deepEqual(pulledNodes(undefined, ["br:ws:acme:main"]), []);
	});
});

describe("which workspace a working thread pulls", () => {
	const wolfWs = new Map([["owner", ["alpha", "beta", "gamma"]], ["solo", ["alpha"]]]);
	const pos = { x: 10, y: 10 };
	it("a wolf in 3 workspaces with one active thread in beta pulls only beta", () => {
		const w = workingThreads([{ id: "t1", wolf: "owner", eventWs: undefined }], { packWs: new Map([["t1", "beta"]]), focusWs: new Map(), wolfWs, pos: () => pos });
		assert.deepEqual(w, [{ workspaces: ["beta"], pos }]);
	});
	it("focus-changed overrides the event, which overrides the pack edge", () => {
		const base = { packWs: new Map([["t1", "gamma"]]), wolfWs, pos: () => pos };
		assert.deepEqual(workingThreads([{ id: "t1", wolf: "owner", eventWs: "alpha" }], { ...base, focusWs: new Map() })[0]!.workspaces, ["alpha"]);
		assert.deepEqual(workingThreads([{ id: "t1", wolf: "owner", eventWs: "alpha" }], { ...base, focusWs: new Map([["t1", "beta"]]) })[0]!.workspaces, ["beta"]);
	});
	it("an unknown thread falls back to the wolf's workspace only when it has exactly one", () => {
		const o = { packWs: new Map<string, string>(), focusWs: new Map<string, string>(), wolfWs, pos: () => pos };
		assert.deepEqual(workingThreads([{ id: "x", wolf: "solo" }], o)[0]!.workspaces, ["alpha"]);
		assert.deepEqual(workingThreads([{ id: "x", wolf: "owner" }], o), []);
	});
});

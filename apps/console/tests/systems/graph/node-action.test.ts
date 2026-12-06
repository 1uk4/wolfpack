import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { nodeAction } = await import("../../../src/systems/graph/model/panel-selection.ts");

describe("nodeAction", () => {
	const threads = [{ id: "howler/abc", wolf: "howler" }];
	it("a thread node opens that thread's route", () => {
		assert.deepEqual(nodeAction("thr:howler/abc", threads), { kind: "thread", wolf: "howler", href: "#/threads?id=howler%2Fabc" });
	});
	it("a wolf node offers its home thread and scopes the panel to that wolf", () => {
		assert.deepEqual(nodeAction("wolf:howler", threads), { kind: "wolf", wolf: "howler", href: "#/threads?id=howler%2Fhome" });
	});
	it("other nodes and unknown threads offer nothing", () => {
		assert.equal(nodeAction("ent:kb-a-1", threads), null);
		assert.equal(nodeAction("thr:nope", threads), null);
		assert.equal(nodeAction(null, threads), null);
	});
});

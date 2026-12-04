import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { presenceThreadOverlay } from "../../../src/systems/graph/model/live/pack-presence.ts";
import { targetNodeId } from "../../../src/systems/graph/model/live/live-targets.ts";

describe("presence thread to overlay", () => {
	it("maps waiting, needs-you, active and the bound task to a status, a step label and a work node", () => {
		const has = (n: string) => n === "work:Abc1234";
		assert.deepEqual(presenceThreadOverlay({ waiting: 3, step: "tool", task: "work-wolfpack-Abc1234" }, { active: true, needsYou: false }, has), { status: "queued", waiting: 3, step: "tool", workNode: "work:Abc1234" });
		assert.equal(presenceThreadOverlay({}, { active: true, needsYou: true }, has).status, "needs-you");
		assert.equal(presenceThreadOverlay({ waiting: 0 }, { active: true, needsYou: false }, has).status, "active");
		assert.equal(presenceThreadOverlay({}, { active: false, needsYou: false }, has).status, "idle");
		assert.equal(presenceThreadOverlay({ task: "work-wolfpack-Nope" }, { active: false, needsYou: false }, has).workNode, undefined);
	});
});

describe("machine and workspace targets", () => {
	it("resolve to mach: and ws: ids, and an unknown kind is ignored", () => {
		const has = (n: string) => n === "mach:mac" || n === "ws:wolfpack" || n === "ent:e1";
		assert.equal(targetNodeId({ kind: "machine", id: "mac" }, has), "mach:mac");
		assert.equal(targetNodeId({ kind: "workspace", id: "wolfpack" }, has), "ws:wolfpack");
		assert.equal(targetNodeId({ kind: "kb-entry", id: "e1" }, has), "ent:e1");
		assert.equal(targetNodeId({ kind: "spaceship", id: "x" }, has), null);
	});
});

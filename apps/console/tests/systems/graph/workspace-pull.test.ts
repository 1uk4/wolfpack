import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LIVE_TUNING } from "../../../src/systems/graph/model/live/live-tuning.ts";
import { easeOffset, workspaceGoals } from "../../../src/systems/graph/model/live/workspace-pull.ts";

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

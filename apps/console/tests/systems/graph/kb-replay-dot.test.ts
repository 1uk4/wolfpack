/** Seam: kb-life-draw replayDotPos: a replay dot's eased trip from the wolf to the entry node. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { replayDotPos } from "../../../src/systems/graph/views/canvas/kb-life-draw.ts";

describe("replayDotPos", () => {
	it("starts at the wolf, is halfway at half the trip, and is gone on arrival", () => {
		const a = { x: 0, y: 0 }, b = { x: 100, y: 200 };
		assert.deepEqual(replayDotPos(a, b, 0, false), { x: 0, y: 0 });
		assert.deepEqual(replayDotPos(a, b, 450, false), { x: 50, y: 100 });
		assert.equal(replayDotPos(a, b, 900, false), null);
	});
	it("draws no travel under reduced motion", () => {
		assert.equal(replayDotPos({ x: 0, y: 0 }, { x: 1, y: 1 }, 100, true), null);
	});
});

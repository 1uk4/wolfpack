/** Seam: kb-life-draw replayFireAt / travelPos: a replay fire follows live's timing (dot trip, then nerve run, lit, ring). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { replayFireAt, travelPos } from "../../../src/systems/graph/views/canvas/kb-life-draw.ts";
import { FIRE_MS } from "../../../src/systems/graph/model/kb-replay.ts";

describe("replayFireAt", () => {
	it("flies the dot for 5000ms, then runs the nerve 1800ms, stays lit 10000ms, rings 2600ms", () => {
		assert.deepEqual(replayFireAt(0, false, true), { travel: 0, st: { phase: "run", t: 0 } });
		assert.equal(replayFireAt(2500, false, true).travel, 0.5);
		assert.equal(replayFireAt(5000, false, true).travel, null);
		assert.deepEqual(replayFireAt(5900, false, true).st, { phase: "run", t: 0.5 });
		assert.equal(replayFireAt(6800 + 1, false, true).st.phase, "lit");
		assert.equal(replayFireAt(16800 + 1, false, true).st.phase, "ring");
		assert.equal(replayFireAt(19400, false, true).st.phase, "done");
		assert.equal(FIRE_MS, 19400);
	});
	it("starts at the nerve with no wolf, and skips run and travel under reduced motion", () => {
		assert.deepEqual(replayFireAt(900, false, false), { travel: null, st: { phase: "run", t: 0.5 } });
		assert.deepEqual(replayFireAt(0, true, true), { travel: null, st: { phase: "lit", t: 0 } });
	});
});

describe("travelPos", () => {
	it("bows sideways mid-trip, lands on the target, and is straight under reduced motion", () => {
		assert.deepEqual(travelPos({ x: 0, y: 0 }, { x: 100, y: 200 }, 0.5, 1, true), { x: 50, y: 100 });
		const end = travelPos({ x: 0, y: 0 }, { x: 100, y: 0 }, 1, 1, false);
		assert.ok(Math.abs(end.x - 100) < 1e-6 && Math.abs(end.y) < 1e-6);
		assert.equal(travelPos({ x: 0, y: 0 }, { x: 100, y: 0 }, 0.5, 1, false).y, 28);
	});
});

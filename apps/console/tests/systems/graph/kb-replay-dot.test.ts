/** Seam: kb-life-draw replayFireAt / travelPos: a replay fire follows live's timing (dot trip, then nerve run, lit, ring). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { replayFireAt, travelPos } from "../../../src/systems/graph/views/canvas/kb-life-draw.ts";
import { FIRE_MS, REPLAY_TIMING as T } from "../../../src/systems/graph/model/kb-replay.ts";

describe("replayFireAt", () => {
	it("flies the dot for 1000ms, then runs the nerve 800ms, stays lit 2200ms, then is done (no ring after the path)", () => {
		assert.deepEqual(replayFireAt(0, false, true, T), { travel: 0, st: { phase: "run", t: 0 } });
		assert.equal(replayFireAt(500, false, true, T).travel, 0.5);
		assert.equal(replayFireAt(1000, false, true, T).travel, null);
		assert.deepEqual(replayFireAt(1400, false, true, T).st, { phase: "run", t: 0.5 });
		assert.equal(replayFireAt(1800 + 1, false, true, T).st.phase, "lit");
		assert.equal(replayFireAt(4000 - 1, false, true, T).st.phase, "lit");
		assert.equal(replayFireAt(4000, false, true, T).st.phase, "done", "no ring phase after the path: replay's ring plays inside the lit phase");
		assert.equal(FIRE_MS, 4000);
	});
	it("starts at the nerve with no wolf, and skips run and travel under reduced motion", () => {
		assert.deepEqual(replayFireAt(400, false, false, T), { travel: null, st: { phase: "run", t: 0.5 } });
		assert.deepEqual(replayFireAt(0, true, true, T), { travel: null, st: { phase: "lit", t: 0 } });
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

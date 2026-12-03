/** The console's stage checks: archived is an item flag, not a stage. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isCompleteStage, isDoneStage } from "../../../src/core/work/stage-phase.ts";

describe("stage-phase", () => {
	it("treats shipped and live as done", () => {
		assert.deepEqual(["shipped", "live"].map(isDoneStage), [true, true]);
	});
	it("knows no archived stage: archived is a flag now (F6-11)", () => {
		assert.equal(isCompleteStage("archived"), false);
		assert.equal(isDoneStage("archived"), false);
	});
	it("treats in_build as neither and cancelled as complete", () => {
		assert.deepEqual([isCompleteStage("in_build"), isDoneStage("in_build")], [false, false]);
		assert.equal(isCompleteStage("cancelled"), true);
	});
});

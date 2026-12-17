/** Seam: thread-cards draftAnswers/draftComplete for sliders (work-wolfpack-fOCbL1B). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { draftAnswers, draftComplete } from "../../../src/systems/thread/model/thread-cards.ts";

const card = (f: object) => ({ tool: "ask", title: "T", fields: [{ id: "s", kind: "slider", label: "S", min: 2, max: 30, step: 1, ...f }] }) as never;

describe("slider answers", () => {
	it("an untouched required slider is complete and submits its default as a number", () => {
		const c = card({ default: 8 });
		assert.equal(draftComplete(c, {}), true);
		assert.deepEqual(draftAnswers(c, {}), { s: { value: 8 } });
	});
	it("a required slider without a default needs a thumb move", () => {
		assert.equal(draftComplete(card({}), {}), false);
	});
	it("a skipped optional slider is omitted even with a default", () => {
		const c = card({ optional: true, default: 8000, min: 0, max: 9000 });
		assert.deepEqual(draftAnswers(c, {}, new Set(["s"])), {});
		assert.deepEqual(draftAnswers(card({ optional: true }), {}), {});
	});
});

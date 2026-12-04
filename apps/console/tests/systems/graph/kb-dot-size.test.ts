import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { KB_DOT_MIN_PX, memoryDotRadius } from "../../../src/systems/graph/model/live/kb-dot-size.ts";

// Wolf icon world radius = badge diameter / 2 * overlay unit 0.55: desktop 34px, phone 38px.
const WOLF_DESKTOP = (34 / 2) * 0.55;
const WOLF_PHONE = (38 / 2) * 0.55;

describe("memory dot size", () => {
	it("stays clearly smaller than the wolf icon at every zoom, and above the visible minimum", () => {
		for (const wolfR of [WOLF_DESKTOP, WOLF_PHONE]) {
			for (const k of [0.6, 1, 1.5, 2, 4]) {
				const dot = memoryDotRadius(wolfR, k);
				assert.ok(dot < 0.4 * wolfR, `k=${k} dot ${dot} vs wolf ${wolfR}`);
				assert.ok(dot * k >= KB_DOT_MIN_PX - 1e-9, `k=${k} dot ${dot * k}px under minimum`);
			}
		}
	});
	it("keeps the same ratio to the wolf at different zooms (it scales with the wolf)", () => {
		assert.equal(memoryDotRadius(10, 1) / 10, memoryDotRadius(10, 3) / 10);
	});
});

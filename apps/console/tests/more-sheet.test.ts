/** Seam: src/shared/shell/more-sheet.ts: when the phone More sheet opens and closes. Misses focus and layout (checked in the browser). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { nextMoreOpen } from "../src/shared/shell/more-sheet.ts";

describe("More sheet", () => {
	it("the More button toggles it", () => {
		assert.equal(nextMoreOpen(false, "toggle"), true);
		assert.equal(nextMoreOpen(true, "toggle"), false);
	});
	it("closes on Escape, outside tap, navigation and choosing an entry", () => {
		for (const e of ["escape", "outside", "navigate", "choose"] as const) assert.equal(nextMoreOpen(true, e), false, e);
	});
	it("stays closed when those events arrive while closed", () => {
		assert.equal(nextMoreOpen(false, "escape"), false);
	});
});

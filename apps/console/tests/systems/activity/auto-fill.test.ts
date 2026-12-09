/** The Activity feed loads on by itself while hidden rows leave the visible list thin, bounded per user action. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { wantAutoFill } = await import("../../../src/systems/activity/model/auto-fill.ts");

const base = { visible: 3, nextCursor: "c", loading: false, failed: false, extraPages: 0 };

describe("wantAutoFill", () => {
	it("loads on while fewer than 20 rows show and a cursor exists, up to 5 extra pages", () => {
		assert.equal(wantAutoFill(base), true);
		assert.equal(wantAutoFill({ ...base, visible: 19 }), true);
		assert.equal(wantAutoFill({ ...base, visible: 20 }), false);
		assert.equal(wantAutoFill({ ...base, extraPages: 4 }), true);
		assert.equal(wantAutoFill({ ...base, extraPages: 5 }), false);
	});
	it("holds still without a cursor, while loading, or after an error", () => {
		assert.equal(wantAutoFill({ ...base, nextCursor: undefined }), false);
		assert.equal(wantAutoFill({ ...base, loading: true }), false);
		assert.equal(wantAutoFill({ ...base, failed: true }), false);
	});
});

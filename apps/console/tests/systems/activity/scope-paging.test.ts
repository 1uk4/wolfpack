/** Scoped Activity auto-loads more history pages while a feature filter finds too few rows, bounded per user action. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { wantMorePages, MIN_SCOPED_ROWS, MAX_EXTRA_PAGES } = await import("../../../src/systems/activity/model/scope-paging.ts");

describe("wantMorePages", () => {
	it("loads on while a scoped list has few matches and a cursor, up to the bound", () => {
		assert.equal(MIN_SCOPED_ROWS, 10);
		assert.equal(MAX_EXTRA_PAGES, 5);
		assert.equal(wantMorePages({ scoped: true, matches: 3, nextCursor: "c", extraPages: 0 }), true);
		assert.equal(wantMorePages({ scoped: true, matches: 3, nextCursor: "c", extraPages: 5 }), false);
		assert.equal(wantMorePages({ scoped: true, matches: 10, nextCursor: "c", extraPages: 0 }), false);
		assert.equal(wantMorePages({ scoped: true, matches: 3, nextCursor: undefined, extraPages: 0 }), false);
		assert.equal(wantMorePages({ scoped: false, matches: 0, nextCursor: "c", extraPages: 0 }), false);
	});
});

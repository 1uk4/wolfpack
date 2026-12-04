/** Seam: src/systems/thread/views/EarlierScroll (pure rules): when the top trigger fires and where the scroll lands after a page loads. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { armedAfter, restoredScrollTop, shouldLoadEarlier } from "../../../src/systems/thread/views/EarlierScroll.ts";

describe("earlier-scroll rules", () => {
	it("arms only once the list has been within 48px of the bottom", () => {
		assert.equal(armedAfter(false, 3000), false);
		assert.equal(armedAfter(false, 48), true);
		assert.equal(armedAfter(true, 3000), true); // stays armed after the reader scrolls up
	});

	it("fires at the top only when armed, more exists and no load runs", () => {
		const base = { armed: true, scrollTop: 10, hasMore: true, loading: false };
		assert.equal(shouldLoadEarlier(base), true);
		assert.equal(shouldLoadEarlier({ ...base, armed: false }), false); // a short list opens at the top: no load until it was at the bottom
		assert.equal(shouldLoadEarlier({ ...base, loading: true }), false); // a second trigger during a load
		assert.equal(shouldLoadEarlier({ ...base, hasMore: false }), false);
		assert.equal(shouldLoadEarlier({ ...base, scrollTop: 900 }), false);
	});

	it("keeps the reader on the same line by the measured height delta", () => {
		assert.equal(restoredScrollTop(20, 1000, 1800), 820);
		assert.equal(restoredScrollTop(0, 1000, 1000), 0); // nothing was added
	});
});

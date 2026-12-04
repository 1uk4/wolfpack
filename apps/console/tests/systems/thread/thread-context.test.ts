/** Seam: model/thread-context contextView (TH-02.3, TH-02.7): the chip's text, the percent of the window and the amber threshold. Pure. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { contextView } = await import("../../../src/systems/thread/model/thread-context.ts");

const ctx = (over: object = {}) => ({ tokens: 38_000, window: 200_000, startAt: 150_000, compactions: { count: 0 }, compacting: false, ...over });

describe("contextView", () => {
	it("reads tokens and the percent of the window", () => {
		assert.deepEqual(contextView(ctx()), { label: "38k tokens \u00b7 19%", percent: 19, warn: false });
		assert.equal(contextView(ctx({ tokens: 999, window: 1000 })).label, "999 tokens \u00b7 100%");
	});

	it("shows only the tokens when the window is unknown", () => {
		assert.deepEqual(contextView(ctx({ window: undefined })), { label: "38k tokens", percent: null, warn: false });
	});

	it("turns amber past the compaction start, not at it", () => {
		assert.equal(contextView(ctx({ tokens: 150_000 })).warn, false);
		assert.equal(contextView(ctx({ tokens: 150_001 })).warn, true);
		assert.equal(contextView(ctx({ tokens: 190_000, startAt: undefined })).warn, false);
	});
});

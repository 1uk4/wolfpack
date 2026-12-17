/** Seam: thread-meta costLabel. The header cost carries its billing tag; without a split it stays untagged. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { costLabel } from "../../../src/systems/thread/model/thread-meta.ts";

const base = { input: 1200, output: 340, cacheRead: 0, cacheWrite: 0, calls: 7, partial: false };

describe("costLabel", () => {
	it("tags a split thread cost by billing", () => {
		assert.equal(costLabel({ ...base, usd: 16.4, apiUsd: 4.1, notionalUsd: 12.3, otherUsd: 0 }), "Cost $4.10 API · $12.30 subscription · est. • 1.2k in / 340 out • 7 calls");
	});
	it("falls back to an untagged figure when the wolf sent no split", () => {
		assert.equal(costLabel({ ...base, usd: 0.43 }), "Cost $0.43 • 1.2k in / 340 out • 7 calls");
	});
});

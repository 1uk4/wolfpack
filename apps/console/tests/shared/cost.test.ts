/** Seam: shared/cost costText. Every money figure carries its billing tag; mixed kinds are split, never summed. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { costText } from "../../src/shared/cost.ts";

const z = { apiUsd: 0, notionalUsd: 0, otherUsd: 0, calls: 3 };

describe("costText", () => {
	it("tags API spend", () => assert.equal(costText({ ...z, apiUsd: 4.1 }), "Cost $4.10 API"));
	it("tags subscription spend as an estimate", () => assert.equal(costText({ ...z, notionalUsd: 12.3 }), "Cost $12.30 subscription · est."));
	it("shows local-only calls as free with no dollar amount", () => assert.equal(costText(z), "Cost local · free"));
	it("splits mixed kinds instead of summing", () => assert.equal(costText({ ...z, apiUsd: 4.1, notionalUsd: 12.3 }), "Cost $4.10 API · $12.30 subscription · est."));
	it("shows a dash for no calls, and can drop the label", () => {
		assert.equal(costText({ ...z, calls: 0 }), "Cost —");
		assert.equal(costText({ ...z, apiUsd: 1 }, { label: false }), "$1.00 API");
	});
});

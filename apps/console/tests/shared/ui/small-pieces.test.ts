/** Seam: src/shared/ui small pure helpers: formatTokens literals and blurAfterPointerClick. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatTokens } from "../../../src/shared/ui/format-tokens.ts";
import { blurAfterPointerClick } from "../../../src/shared/ui/focus-hygiene.ts";

describe("formatTokens", () => {
	it("abbreviates thousands and millions with at most one decimal", () => {
		assert.equal(formatTokens(38000), "38k");
		assert.equal(formatTokens(1234567), "1.2M");
		assert.equal(formatTokens(999), "999");
		assert.equal(formatTokens(1500), "1.5k");
		assert.equal(formatTokens(1000), "1k");
	});
});

describe("blurAfterPointerClick", () => {
	const press = (detail: number) => {
		let blurred = false;
		blurAfterPointerClick({ detail, currentTarget: { blur: () => (blurred = true) } } as never);
		return blurred;
	};
	it("blurs on a mouse click but not on keyboard activation", () => {
		assert.equal(press(1), true);
		assert.equal(press(0), false);
	});
});

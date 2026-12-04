/** Seam: src/shared/ui/z-layers.ts: the one z scale. Misses actual stacking (checked in the browser). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Z, zClass } from "../../../src/shared/ui/z-layers.ts";

describe("z layers", () => {
	it("stack in order from base up to toast, and each has a matching Tailwind class", () => {
		const order = ["base", "sticky", "dropdown", "sheet", "modal", "toast"] as const;
		for (let i = 1; i < order.length; i++) assert.ok(Z[order[i]] > Z[order[i - 1]], order[i]);
		assert.equal(zClass.sheet, "z-40");
		assert.equal(zClass.toast, "z-60");
	});
});

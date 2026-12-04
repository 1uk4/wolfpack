/** Seam: src/shared/ui/z-layers.ts: the one z scale. Misses actual stacking (checked in the browser). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Z, zClass } from "../../../src/shared/ui/z-layers.ts";

describe("z layers", () => {
	it("stack in order from base up to toast, and each has a matching Tailwind class", () => {
		const order = ["base", "sticky", "dropdown", "sheet", "modal", "toast"] as const;
		order.slice(1).forEach((name, i) => assert.ok(Z[name] > Z[order[i]!], name));
		assert.equal(zClass.sheet, "z-40");
		assert.equal(zClass.toast, "z-60");
	});
});

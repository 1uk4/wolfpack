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
	it("a portalled menu or popover sits above the chat bar, sheets and modals it can open from, below toasts", () => {
		assert.ok(Z.popover > Z.modal && Z.popover > Z.sheet && Z.popover < Z.toast);
		assert.ok(Z.popover > 42, "above the chat bar's z-40 and its sheet's z-42");
		assert.equal(zClass.popover, "z-55");
	});
});

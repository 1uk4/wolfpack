import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { cn } from "../../../src/shared/ui/cn.ts";

describe("cn with the phone shell primitives", () => {
	it("lets a later height or padding class override h-app / pt-safe like any other utility", () => {
		assert.equal(cn("h-app", "h-full"), "h-full");
		assert.equal(cn("min-h-app", "min-h-0"), "min-h-0");
		assert.equal(cn("max-h-vp-60", "max-h-40"), "max-h-40");
		assert.equal(cn("h-vp-70", "h-10"), "h-10");
		assert.equal(cn("pt-safe", "pt-4"), "pt-4");
		assert.equal(cn("pb-safe", "pb-2"), "pb-2");
	});
	it("keeps unrelated primitives together", () => {
		assert.equal(cn("h-app", "pt-safe", "max-h-app"), "h-app pt-safe max-h-app");
	});
});

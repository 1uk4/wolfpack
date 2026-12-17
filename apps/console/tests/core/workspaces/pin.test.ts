import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pinBadge } from "../../../src/core/workspaces/pin.ts";

describe("pinBadge", () => {
	it("carries path, line range and +/- counts as the label and the composer text", () => {
		const b = pinBadge({ path: "src/a.ts", startLine: 4, endLine: 9, added: 3, removed: 1 });
		assert.equal(b.label, "src/a.ts:4-9 (+3 −1)");
		assert.equal(b.text, "src/a.ts:4-9");
	});
	it("shows a single line once", () => {
		assert.equal(pinBadge({ path: "a.ts", startLine: 7, endLine: 7, added: 0, removed: 2 }).label, "a.ts:7 (+0 −2)");
	});
});

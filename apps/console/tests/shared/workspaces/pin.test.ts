import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pinBadge } from "../../../src/shared/workspaces/pin.ts";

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

import { clearPins, getPins, pinToComposer, unpin, withPins } from "../../../src/shared/workspaces/pin-bus.ts";

describe("pin bus", () => {
	it("a base-view pin has no counts, and send text appends every pinned reference", () => {
		clearPins();
		assert.equal(pinBadge({ path: "a.ts", startLine: 1, endLine: 3 }).label, "a.ts:1-3");
		pinToComposer(pinBadge({ path: "a.ts", startLine: 1, endLine: 3, added: 2, removed: 0 }));
		pinToComposer(pinBadge({ path: "b.ts", startLine: 5, endLine: 5 }));
		assert.equal(withPins("look", getPins()), "look\n\na.ts:1-3 b.ts:5");
		unpin("a.ts:1-3");
		assert.deepEqual(getPins().map((p) => p.label), ["b.ts:5"]);
		clearPins();
	});
});

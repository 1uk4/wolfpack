import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { glyphNodeIds, glyphPlacement } from "../../../src/systems/graph/views/canvas/workspace-glyph.ts";

describe("workspace glyph replaces the node", () => {
	it("a node with a glyph is listed so the renderer skips its disc", () => {
		const ids = glyphNodeIds([{ node: "dom:docs", icon: "folder", color: "#abc" }]);
		assert.equal(ids.has("dom:docs"), true);
		assert.equal(ids.has("dom:other"), false);
		assert.equal(glyphNodeIds(undefined).size, 0);
	});
	it("the glyph is centred on the node and about the disc's diameter", () => {
		const p = glyphPlacement({ x: 100, y: 50 }, 10, 1);
		assert.equal(p.size, 20);
		assert.equal(p.scale, 20 / 24);
		// the 24-box centre (12,12) lands on the node
		assert.equal(p.tx + 12 * p.scale, 100);
		assert.equal(p.ty + 12 * p.scale, 50);
	});
	it("a tiny disc keeps a legible glyph on screen", () => {
		assert.equal(glyphPlacement({ x: 0, y: 0 }, 2, 2).size, 9);
	});
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { scopeForNode, selectionHref, tabForNode } from "../../../src/systems/graph/model/panel-selection.ts";

describe("panel selection", () => {
	it("a KB entry node belongs to the Knowledge tab; other nodes name no tab", () => {
		assert.equal(tabForNode("ent:kb-alpha-Entry001"), "kb");
		assert.equal(tabForNode("dom:alpha"), null);
		assert.equal(tabForNode(null), null);
	});
	it("a picked KB node, from a canvas click or the search box, links to the Knowledge tab and keeps the other query; other nodes link nowhere", () => {
		assert.equal(selectionHref("ent:kb-a-1", new URLSearchParams("tab=activity&x=1")), "#/kb?tab=kb&x=1");
		assert.equal(selectionHref("dom:alpha", new URLSearchParams("")), null);
		assert.equal(selectionHref(null, new URLSearchParams("")), null);
	});
});

describe("scope follows the selection", () => {
	const threads = [
		{ id: "hal/home", wolf: "hal", workNode: "work:Zz1" },
		{ id: "hal/Ab12CdE", wolf: "hal", workNode: "work:Ab12CdE" },
		{ id: "hal/Qq9", wolf: "hal", workNode: null },
	];
	it("nothing selected, or a node that is not a wolf or thread, is All wolves", () => {
		assert.deepEqual(scopeForNode(null, threads), {});
		assert.deepEqual(scopeForNode("ent:kb-a-1", threads), {});
		assert.deepEqual(scopeForNode("thr:gone/x", threads), {});
	});
	it("a wolf node scopes to that wolf", () => {
		assert.deepEqual(scopeForNode("wolf:hal", threads), { wolf: "hal" });
	});
	it("a feature thread (bound work, not home) scopes to its wolf and feature; home and unbound threads to the wolf", () => {
		assert.deepEqual(scopeForNode("thr:hal/Ab12CdE", threads), { wolf: "hal", feature: "Ab12CdE" });
		assert.deepEqual(scopeForNode("thr:hal/home", threads), { wolf: "hal" });
		assert.deepEqual(scopeForNode("thr:hal/Qq9", threads), { wolf: "hal" });
	});
});

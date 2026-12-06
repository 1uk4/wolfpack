import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { panelSelection, tabForNode } from "../../../src/systems/graph/model/panel-selection.ts";

describe("panel selection", () => {
	it("a KB entry node belongs to the Knowledge tab; other nodes name no tab", () => {
		assert.equal(tabForNode("ent:kb-alpha-Entry001"), "kb");
		assert.equal(tabForNode("dom:alpha"), null);
		assert.equal(tabForNode(null), null);
	});
	it("the panel's empty id clears the selection; any other id selects that node", () => {
		assert.equal(panelSelection(""), null);
		assert.equal(panelSelection("ent:x"), "ent:x");
	});
});

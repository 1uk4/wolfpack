/** The contribution verb reads "work item"; other verbs keep their protocol name. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { labelForVerb } from "../../../src/systems/activity/model/type-icons.ts";

describe("labelForVerb", () => {
	it("labels contribution as work item and leaves other verbs alone", () => {
		assert.equal(labelForVerb("contribution"), "work item");
		assert.equal(labelForVerb("shipped"), "shipped");
	});
});

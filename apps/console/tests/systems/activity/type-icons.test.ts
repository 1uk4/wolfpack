/** The contribution verb reads "work item edited" with an edit icon; other verbs keep their protocol name. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SquarePen } from "lucide-react";
import { ICON_FOR_VERB, labelForVerb } from "../../../src/systems/activity/model/type-icons.ts";

describe("labelForVerb", () => {
	it("labels contribution as work item and leaves other verbs alone", () => {
		assert.equal(labelForVerb("contribution"), "work item edited");
		assert.equal(ICON_FOR_VERB.contribution, SquarePen);
		assert.equal(labelForVerb("shipped"), "shipped");
	});
});

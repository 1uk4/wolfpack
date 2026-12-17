/** Seam: src/systems/thread/model/ask-drafts: questionnaire text fields keep a draft per thread + ask call + field until the ask is submitted. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { askDraftKey, clearAskDrafts, loadAskDrafts } from "../../../src/systems/thread/model/ask-drafts.ts";
import { createDrafts } from "../../../src/systems/thread/model/drafts.ts";

const memory = () => {
	let value: unknown = null;
	return { read: async () => value, write: async (v: unknown) => { value = v; } };
};

describe("ask drafts", () => {
	it("restores each field's text after a reload and drops all of them on submit", async () => {
		const port = memory();
		const first = createDrafts(port);
		first.set(askDraftKey("t1", "c1", "q1"), "free answer");
		first.set(askDraftKey("t1", "c1", "q2"), "other box");
		first.set(askDraftKey("t1", "c1", "note"), "my note");
		first.set(askDraftKey("t1", "c2", "q1"), "a different ask");
		await first.flush();

		const reloaded = createDrafts(port);
		assert.deepEqual(await loadAskDrafts(reloaded, "t1", "c1", ["q1", "q2"]), { q1: "free answer", q2: "other box", note: "my note" });

		await clearAskDrafts(reloaded, "t1", "c1", ["q1", "q2"]);
		assert.deepEqual(await loadAskDrafts(createDrafts(port), "t1", "c1", ["q1", "q2"]), {});
		assert.equal(await createDrafts(port).load(askDraftKey("t1", "c2", "q1")), "a different ask");
	});
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { clampPage, dockIndex } from "../../../src/systems/thread/model/ask-dock";
import { foldCardEvent, NO_CARDS } from "../../../src/systems/thread/model/thread-cards";
import { draftAnswers } from "../../../src/systems/thread/model/thread-cards";

const f = (id: string) => ({ id, label: id, kind: "free-text" as const });
const card = (ids: string[], extra = {}) => ({ tool: "ask", paged: true, fields: ids.map(f), steps: ids.map((i) => ({ title: i, fields: [i] })), ...extra });

describe("ask dock", () => {
	it("keeps the cursor on its call id and falls back to the oldest", () => {
		const paged = [{ callId: "a" }, { callId: "b" }];
		assert.equal(dockIndex(paged, "b"), 1);
		assert.equal(dockIndex(paged, "gone"), 0);
		assert.equal(dockIndex(paged, null), 0);
	});
	it("a revise re-announced under the original call id replaces the card, and the reached page clamps", () => {
		let c = foldCardEvent(NO_CARDS, { type: "card-pending", card: { callId: "k", card: card(["q1", "q2", "q3"]), pageIndex: 2 } as never });
		c = foldCardEvent(c, { type: "card-pending", card: { callId: "k", card: card(["q1", "q4"], { revises: "k" }), pageIndex: 1 } as never });
		assert.equal(c.pending.length, 1);
		assert.deepEqual(c.pending[0]!.card.steps!.map((s) => s.fields[0]), ["q1", "q4"]);
		assert.equal(clampPage(2, c.pending[0]!.card.steps!.length), 1);
	});
	it("one submit carries every page's answers", () => {
		const cd = card(["q1", "q2"]) as never;
		const a = draftAnswers(cd, { q1: { value: "x" }, q2: { value: "y" } } as never);
		assert.deepEqual(Object.keys(a).sort(), ["q1", "q2"]);
	});
});

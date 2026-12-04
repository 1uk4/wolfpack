/** Seam: src/systems/thread/model/ask-answer (pure model of a settled ask: confidence stops, display parsing, compact form). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	answerRecordFromCard, CONFIDENCE_STOPS, DEFAULT_CONFIDENCE_INDEX, askAnswerSummary, compactAnswerForModel, confidenceStopIndex, dismissedAnswer, parseAskDisplayInput, snapConfidence,
	type AskAnswerRecord,
} from "../../../src/systems/thread/model/ask-answer.ts";

const rec = (over: Partial<AskAnswerRecord> = {}): AskAnswerRecord => ({ question: "Q?", options: [], answers: [], ...over });

describe("ask-answer model", () => {
	it("maps a settled protocol card and its answers to the record AnsweredCard draws", () => {
		const card = { tool: "ask", title: "Which path?", fields: [
			{ id: "q", kind: "single", label: "Which path?", options: [{ label: "Fast", value: "f" }, { label: "Safe", value: "s" }] },
			{ id: "why", kind: "free-text", label: "Why?" },
			{ id: "confidence", kind: "slider", label: "How sure?", min: 0, max: 100, step: 10 },
		] } as never;
		const r = answerRecordFromCard(card, { q: { value: "s" }, why: { value: "less risk" }, confidence: { value: 70 } } as never);
		assert.deepEqual(r, { question: "Which path?", options: [{ index: 1, label: "Fast" }, { index: 2, label: "Safe" }], answers: [{ index: 2, label: "Safe", value: "s" }], text: "less risk", confidence: 70 });
		const other = answerRecordFromCard(card, { q: { value: "slow", other: true } } as never);
		assert.deepEqual([other.answers, other.other], [[], "slow"]);
	});

	it("has six confidence stops with 50 as the default", () => {
		assert.deepEqual([...CONFIDENCE_STOPS], [0, 30, 50, 70, 90, 100]);
		assert.equal(CONFIDENCE_STOPS[DEFAULT_CONFIDENCE_INDEX], 50);
	});
	it("snaps by rounding and clamping, and finds stop indexes", () => {
		assert.equal(snapConfidence(-5), 0);
		assert.equal(snapConfidence(140), 100);
		assert.equal(snapConfidence(72.6), 73);
		assert.equal(confidenceStopIndex(50), 2);
		assert.equal(confidenceStopIndex(51), -1);
	});
	it("parses options given as a JSON string, with descriptions", () => {
		const out = parseAskDisplayInput({ details: " more ", options: JSON.stringify([{ label: " A ", description: "da" }, { label: "B" }]) });
		assert.deepEqual(out, { details: "more", options: [{ label: "A", description: "da" }, { label: "B" }] });
	});
	it("treats duplicate values as no options, and malformed input as undefined", () => {
		assert.deepEqual(parseAskDisplayInput({ options: [{ label: "A" }, { label: "A" }] })?.options, []);
		assert.equal(parseAskDisplayInput(null), undefined);
		assert.equal(parseAskDisplayInput(7), undefined);
		assert.equal(parseAskDisplayInput({ details: 5, options: "x" }), undefined);
	});
	it("compacts a dismissed record to kind and dismissed only", () => {
		assert.deepEqual(compactAnswerForModel(dismissedAnswer("Q?")), { kind: "ask", dismissed: true });
	});
	it("compacts only present fields, with thinking winning over note", () => {
		assert.deepEqual(compactAnswerForModel(rec({ note: "n" })), { kind: "ask", thinking: "n" });
		assert.deepEqual(compactAnswerForModel(rec({ note: "n", thinking: "t" })), { kind: "ask", thinking: "t" });
		assert.deepEqual(compactAnswerForModel(rec({ text: "", other: "", answers: [] })), { kind: "ask" });
		const full = compactAnswerForModel(rec({ answers: [{ index: 2, label: "B", value: "b" }], other: "o", text: "t", confidence: 70 }));
		assert.deepEqual(full, { kind: "ask", answers: [{ index: 2, label: "B" }], text: "t", other: "o", confidence: 70 });
		assert.deepEqual(compactAnswerForModel({ ...rec(), answers: "bad" as never }), { kind: "ask" });
	});
	it("summarises picked labels, then Other, then free text", () => {
		assert.deepEqual(askAnswerSummary(rec({ answers: [{ index: 1, label: "A", value: "a" }, { index: 3, label: "C", value: "c" }], other: "o", text: "t" })), ["A", "C", "o", "t"]);
	});
});

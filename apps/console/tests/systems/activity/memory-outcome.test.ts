/** The KB rows name their topic and what the curator did with it; the join key is the den topic id. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { outcomeFor, outcomeText, promoteLine, topicTitle, WAITING_TEXT } from "../../../src/systems/activity/model/memory-outcome.ts";

const done = (id: string, ref: string, data: object, target: object | undefined = { kind: "kb-entry", id: "kb-acme-x1", domain: "acme" }) => ({ id, source: "activity", ts: 5, verb: "curate-done", target, data: { ref, topicIds: [ref], ...data } }) as never;
const promote = (data: object) => ({ id: "p", source: "activity", ts: 4, verb: "memory-promote", target: { kind: "domain", id: "acme" }, domain: "acme", data }) as never;

describe("topicTitle", () => {
	it("makes a sentence from a den topic slug", () => assert.equal(topicTitle("release-procedure-and-deploy"), "Release procedure and deploy"));
});

describe("promoteLine", () => {
	it("shows the topic title, 'N topics' for several with the titles on hover, and the work title for graduation and work variants", () => {
		assert.deepEqual(promoteLine(promote({ ref: "c1", topicIds: ["release-procedure"] }), undefined), { text: "Release procedure", title: "Release procedure" });
		assert.deepEqual(promoteLine(promote({ ref: "c1", topicIds: ["a-b", "c-d"] }), undefined), { text: "2 topics", title: "A b, C d" });
		assert.equal(promoteLine(promote({ kind: "graduation", workItem: "work-acme-Q1", ref: "c", topicIds: ["t"] }), "Ship it").text, "Ship it · graduation");
		assert.equal(promoteLine(promote({ kind: "work", workItem: "work-acme-Q1", ref: "c" }), "Ship it").text, "Ship it · work record");
	});
});

describe("outcomeFor", () => {
	const promoted = promote({ ref: "c1", topicIds: ["t-one"] });
	it("joins promote to curate-done by den topic id and says what happened", () => {
		const rows = [done("d1", "other", { outcome: "parked" }), done("d2", "t-one", { outcome: "merge", sectionTitle: "Deploys" })];
		const o = outcomeFor(promoted, rows);
		assert.deepEqual(o, { lead: "merged into", entryId: "kb-acme-x1", section: "Deploys" });
		assert.equal(outcomeText(o!, "Release guide"), "merged into Release guide · Deploys");
	});
	it("says new entry for a create, shows parked, rejected and unknown outcomes as they are, falls back to the entry id", () => {
		assert.equal(outcomeText(outcomeFor(promoted, [done("d", "t-one", { outcome: "create", sectionTitle: "Ops" })])!, undefined), "new entry kb-acme-x1 · Ops");
		assert.equal(outcomeText(outcomeFor(promoted, [done("d", "t-one", { outcome: "parked" }, undefined)])!, undefined), "parked");
		assert.equal(outcomeText(outcomeFor(promoted, [done("d", "t-one", { outcome: "rejected" }, undefined)])!, undefined), "rejected");
		assert.equal(outcomeText(outcomeFor(promoted, [done("d", "t-one", { outcome: "weird" }, undefined)])!, undefined), "weird");
	});
	it("is undefined while no curate-done matches", () => {
		assert.equal(outcomeFor(promoted, [done("d", "zzz", { outcome: "merge" })]), undefined);
		assert.equal(WAITING_TEXT, "waiting for the curator");
	});
});

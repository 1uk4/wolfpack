import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fuzzyScore } from "../../../src/systems/work/model/fuzzy.ts";

// The Work table's search: every word of the query must be found in some field of the row.
describe("Work search score", () => {
	it("needs every word in some field, ignoring case", () => {
		assert.notEqual(fuzzyScore("SHIP console", "work-alpha-Feat001", "Ship the console"), null);
		assert.equal(fuzzyScore("ship tests", "work-alpha-Feat001", "Ship the console"), null);
	});

	it("scores a whole field above a field start above a match inside a field", () => {
		const whole = fuzzyScore("plan", "plan")!;
		const start = fuzzyScore("plan", "planning")!;
		const inside = fuzzyScore("plan", "the plan b")!;
		assert.ok(whole > start && start > inside, `${whole} > ${start} > ${inside}`);
	});

	it("rewards a query that appears whole in one field, across a dash", () => {
		assert.ok(fuzzyScore("web app", "web-app-shell")! > fuzzyScore("web shell", "web-app-shell")!);
	});

	it("matches everything with 0 when the query is blank", () => {
		assert.equal(fuzzyScore("  ", "anything"), 0);
	});
});

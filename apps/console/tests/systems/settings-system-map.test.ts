import assert from "node:assert/strict";
import { test } from "node:test";
import { canEditPrompt, estimateTokens, flowLanes, orderParts } from "../../src/systems/settings/model/system-map.ts";

const map = {
	id: "m", title: "M", summary: "s",
	trigger: { kind: "schedule" as const, description: "every 12h" },
	actors: [{ id: "wolf", kind: "wolf" as const, label: "Wolf" }],
	modelCalls: [{ id: "call", label: "Call", step: "x", tier: "smart", promptIds: ["memory.consolidate-a"] }],
	codeSteps: [{ id: "code", label: "Code", codeRef: "a.ts:1" }],
	stores: [{ id: "den", kind: "den" as const, label: "Den" }],
	edges: [],
};

test("assigns trigger, actors and code steps, model calls and stores to four lanes in order", () => {
	const lanes = flowLanes(map);
	assert.deepEqual(lanes.map((l) => l.title), ["Trigger", "Agents & services", "Model", "Results & stores"]);
	assert.deepEqual(lanes.map((l) => l.nodes.map((n) => n.id)), [["trigger"], ["wolf", "code"], ["call"], ["den"]]);
});

test("estimates tokens as chars/4, rounded up", () => {
	assert.equal(estimateTokens("a".repeat(401)), 101);
	assert.equal(estimateTokens(""), 0);
});

test("allows editing only memory.consolidate-* prompts", () => {
	assert.equal(canEditPrompt("memory.consolidate-append"), true);
	assert.equal(canEditPrompt("memory.observe"), false);
	assert.equal(canEditPrompt("kb.memory.consolidate-x"), false);
});

test("orders parts by fixed kind order and drops kinds that do not exist", () => {
	const parts = [
		{ kind: "output" as const, marker: "o", start: 50, end: 60 },
		{ kind: "role" as const, marker: "r", start: 0, end: 10 },
		{ kind: "rules" as const, marker: "u", start: 20, end: 30 },
	];
	assert.deepEqual(orderParts(parts).map((p) => p.kind), ["role", "rules", "output"]);
	assert.deepEqual(orderParts(undefined), []);
});

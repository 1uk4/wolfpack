import assert from "node:assert/strict";
import { test } from "node:test";
import { edgeOpacity, nodeOpacities } from "./highlight-sets";

const sets = [
	{ ids: new Set(["dom", "sec", "a"]), opacity: 1 },
	{ ids: new Set(["dom", "sec", "b"]), opacity: 0.4 },
];

test("a node in several sets takes the highest opacity", () => {
	const m = nodeOpacities(sets);
	assert.equal(m.get("dom"), 1);
	assert.equal(m.get("b"), 0.4);
	assert.equal(m.get("zzz"), undefined);
});

test("an edge is lit only when both ends share a set, at that set's opacity", () => {
	assert.equal(edgeOpacity(sets, "sec", "b", 0.2), 0.4);
	assert.equal(edgeOpacity(sets, "dom", "sec", 0.2), 1);
	assert.equal(edgeOpacity(sets, "a", "b", 0.2), 0.2);
});

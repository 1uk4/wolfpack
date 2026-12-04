import assert from "node:assert/strict";
import { test } from "node:test";
import { denCount, poolReading } from "../../src/systems/memory/model";

test("BUG-09: a status with no pool says so instead of a bare dash with no bar", () => {
	assert.deepEqual(poolReading(null), { text: "No pool reading yet", fill: null });
});

test("BUG-09: a known pool shows tokens against the threshold and a bar", () => {
	const r = poolReading({ count: 22, tokens: 8600, consolidateAtTokens: 40000, poolTarget: 10000, trigger: "hybrid" });
	assert.equal(r.text, "8.6k of 40k · consolidates when full");
	assert.equal(r.fill, 0.215);
});

test("BUG-07: the Den count comes from the tree's untagged pending, not the pool total", () => {
	const tree = { features: [], other: [], den: { pending: 4 } };
	assert.equal(denCount(tree, { count: 22 }), 4);
	assert.equal(denCount(null, { count: 22 }), null);
});

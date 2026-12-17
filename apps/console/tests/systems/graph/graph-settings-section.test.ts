import assert from "node:assert/strict";
import { describe, it } from "node:test";
import graph from "../../../src/systems/graph/index.ts";

describe("graph manifest", () => {
	it("contributes no Settings section (the Graph section was removed)", () => {
		assert.deepEqual(graph.settings ?? [], []);
	});
});

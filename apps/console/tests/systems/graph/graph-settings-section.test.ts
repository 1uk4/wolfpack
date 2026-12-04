import assert from "node:assert/strict";
import { describe, it } from "node:test";
import graph from "../../../src/systems/graph/index.ts";

describe("graph manifest", () => {
	it("adds its render switches to the Settings page as the Graph section", () => {
		assert.deepEqual((graph.settings ?? []).map((s) => ({ id: s.id, title: s.title })), [{ id: "render", title: "Graph" }]);
	});
});

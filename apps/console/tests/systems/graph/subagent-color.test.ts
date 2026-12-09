import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { subagentDotColor } from "../../../src/systems/graph/model/live/subagent-color.ts";

const groups = [{ id: "ws:wolfpack", color: "#aa3300" }, { id: "dom:x", color: "#00ff00" }];
describe("subagent dot colour", () => {
	it("takes the colour of its workspace's group, else the wolf colour", () => {
		assert.equal(subagentDotColor("wolfpack", groups, "#111111"), "#aa3300");
		assert.equal(subagentDotColor("other", groups, "#111111"), "#111111");
		assert.equal(subagentDotColor(undefined, groups, "#111111"), "#111111");
		assert.equal(subagentDotColor("x", groups, "#111111"), "#111111"); // only ws: groups count
	});
});

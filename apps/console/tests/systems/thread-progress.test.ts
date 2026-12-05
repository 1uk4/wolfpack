import assert from "node:assert/strict";
import { test } from "node:test";
import { domainOfWorkId, tasksByParent } from "../../src/systems/work/model/thread-progress";

test("a work id's domain keeps its hyphens: the short id is the last segment", () => {
	assert.equal(domainOfWorkId("work-wolfpack-2SvgkIh"), "wolfpack");
	assert.equal(domainOfWorkId("work-my-team-2SvgkIh"), "my-team");
	assert.equal(domainOfWorkId("nope"), null);
});

test("graduated tasks count as done and archived ones are left out", () => {
	const t = tasksByParent([
		{ id: "a", stage: "graduated", partOf: "f" }, { id: "b", stage: "doing", partOf: "f" }, { id: "c", stage: "archived", partOf: "f" },
	]);
	assert.deepEqual(t.get("f"), { done: 1, total: 2 });
});

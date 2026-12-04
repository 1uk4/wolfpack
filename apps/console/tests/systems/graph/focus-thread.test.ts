import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { focusThreadHref, threadFocusNode } from "../../../src/systems/graph/model/live/focus-thread.ts";

const on = (...ids: string[]) => (n: string) => ids.includes(n);
const bound = { kind: "work-item", id: "work-wolfpack-TASK" };

describe("which graph node the Focus thread button flies to", () => {
	it("prefers the thread's own feature node, then its bound task, then the domain", () => {
		const t = { feature: "work-wolfpack-FEAT", bound };
		assert.equal(threadFocusNode(t, on("work:FEAT", "work:TASK", "dom:wolfpack"), "wolfpack"), "work:FEAT");
		assert.equal(threadFocusNode(t, on("work:TASK", "dom:wolfpack"), "wolfpack"), "work:TASK");
		assert.equal(threadFocusNode(t, on("dom:wolfpack"), "wolfpack"), "dom:wolfpack");
	});
	it("gives null when nothing of the thread is on the map", () => {
		assert.equal(threadFocusNode({}, on("ent:x"), "wolfpack"), null);
		assert.equal(threadFocusNode(undefined, on("dom:wolfpack"), undefined), null);
	});
});

describe("the graph link that focuses a thread from another page", () => {
	it("carries the wolf and thread id in the focusThread param", () => {
		assert.equal(focusThreadHref({ wolf: "howler", threadId: "howler/feat-a" }), "/graph?focusThread=howler%2Fhowler%2Ffeat-a");
	});
});

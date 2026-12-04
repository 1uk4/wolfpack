/** Seam: systems/thread/model/thread-color: the accent a thread page paints. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { barAccent, threadAccent } from "../../../src/systems/thread/model/thread-color.ts";

describe("threadAccent", () => {
	it("gives the same colour for the same thread id", () => {
		assert.deepEqual(threadAccent("howler/f1"), threadAccent("howler/f1"));
		assert.match(threadAccent("howler/f1").hex, /^#[0-9a-f]{6}$/i);
	});
	it("lets a colour set on the thread win over the id", () => {
		assert.equal(threadAccent("howler/f1", "pink").key, "pink");
		assert.notEqual(threadAccent("howler/f1", "pink").hex, threadAccent("howler/f1", "blue").hex);
	});
	it("ignores an unknown colour and falls back to the id", () => {
		assert.equal(threadAccent("howler/f1", "chartreuse").key, threadAccent("howler/f1").key);
	});
});

describe("barAccent", () => {
	const home = { id: "howler/home", kind: "home" };
	it("gives a sub-agent its parent's colour: the wolf's own colour under a home thread, the parent's id colour under a feature", () => {
		assert.equal(barAccent({ id: "howler/home/s1", parentThreadId: "howler/home" }, [home], "pink").key, "pink");
		const feature = { id: "howler/f1", kind: "feature" };
		assert.equal(barAccent({ id: "howler/f1/s1", parentThreadId: "howler/f1" }, [feature], "pink").key, threadAccent("howler/f1").key);
	});
	it("keeps a thread's own colour over the inherited one, and a plain thread's own rule", () => {
		assert.equal(barAccent({ id: "howler/home/s1", parentThreadId: "howler/home", settings: { color: "blue" } }, [home], "pink").key, "blue");
		assert.equal(barAccent({ id: "howler/f1" }, [], "pink").key, "pink");
	});
});

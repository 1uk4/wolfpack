/** Seam: systems/thread/model/thread-color: the accent a thread page paints. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { threadAccent } from "../../../src/systems/thread/model/thread-color.ts";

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

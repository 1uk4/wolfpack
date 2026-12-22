/** Seam: model/kept-threads (which thread views the host keeps mounted). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dropRecent, keepCap, touchRecent } from "../../../src/systems/thread/model/kept-threads.ts";

describe("kept threads", () => {
	it("puts the current thread first and keeps at most 3, dropping the oldest", () => {
		let r: readonly string[] = [];
		for (const id of ["a", "b", "c"]) r = touchRecent(r, id, 3);
		assert.deepEqual(r, ["c", "b", "a"]);
		assert.deepEqual(touchRecent(r, "d", 3), ["d", "c", "b"]);
		assert.deepEqual(touchRecent(r, "a", 3), ["a", "c", "b"]);
	});
	it("returns the same array when the current thread is already first", () => {
		const r = ["a", "b"];
		assert.equal(touchRecent(r, "a", 3), r);
	});
	it("a removed thread leaves the list", () => {
		assert.deepEqual(dropRecent(["a", "b", "c"], "b"), ["a", "c"]);
	});
	it("wp.threadKeep=1 caps at one view (today's behaviour)", () => {
		assert.equal(keepCap({ getItem: (k) => (k === "wp.threadKeep" ? "1" : null) }), 1);
		assert.equal(keepCap({ getItem: () => null }), 3);
		assert.deepEqual(touchRecent(["a", "b"], "c", 1), ["c"]);
	});
});

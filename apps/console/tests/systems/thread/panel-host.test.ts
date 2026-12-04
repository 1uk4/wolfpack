import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseSelections, resolveSelected, withSelection } from "../../../src/systems/thread/model/panel-host.ts";

describe("panel host selection", () => {
	it("falls back to the first panel when the chosen one is gone", () => {
		assert.equal(resolveSelected("viewer", ["status", "viewer"]), "viewer");
		assert.equal(resolveSelected("viewer", ["status"]), "status");
		assert.equal(resolveSelected(undefined, []), null);
	});

	it("keeps the choice per thread, newest last, capped at 50 threads, ignoring bad storage", () => {
		assert.deepEqual(parseSelections("not json"), {});
		assert.deepEqual(parseSelections('{"a":"viewer","b":3,"c":""}'), { a: "viewer" });
		let s: Record<string, string> = {};
		for (let i = 0; i < 52; i++) s = withSelection(s, `t${i}`, "viewer");
		assert.equal(Object.keys(s).length, 50);
		assert.equal(s["t0"], undefined);
		assert.deepEqual(Object.keys(withSelection({ a: "x", b: "y" }, "a", "z")), ["b", "a"]);
	});
});

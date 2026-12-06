import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { applyTyped, multiParts, replyLabel } from "../../../src/systems/thread/model/ask-fields";

const free = { id: "a", label: "A", kind: "free-text" } as never;
const single = { id: "s", label: "S", kind: "single", options: [{ label: "x", value: "x" }], allowOther: true } as never;
const noOther = { id: "n", label: "N", kind: "single", options: [], allowOther: false } as never;
const multi = { id: "m", label: "M", kind: "multi", options: [{ label: "x", value: "x" }], allowOther: true } as never;

describe("ask fields", () => {
	it("replyLabel strips markdown and cuts at 40", () => {
		assert.equal(replyLabel({ label: "**Pick** the [docs](http://x.io/a_(b)) ![i](u)" }), "Pick the docs");
		assert.equal(replyLabel({ label: "a".repeat(50) }), `${"a".repeat(39)}…`);
	});
	it("typed text answers a free question, picks Other on single, adds a custom to multi, and skips a field without Other", () => {
		const out = applyTyped([free, single, noOther, multi], { m: { value: ["x"] } } as never, { a: " hi ", s: "mine", n: "no", m: "more" });
		assert.deepEqual(out["a"], { value: "hi" });
		assert.deepEqual(out["s"], { value: "mine", other: true });
		assert.equal(out["n"], undefined);
		assert.deepEqual(out["m"], { value: ["x", "more"], other: ["more"] });
	});
	it("multiParts splits picks from custom entries", () => {
		assert.deepEqual(multiParts({ value: ["x", "c"], other: ["c"] } as never), { picked: ["x"], custom: ["c"] });
		assert.deepEqual(multiParts(undefined), { picked: [], custom: [] });
	});
});

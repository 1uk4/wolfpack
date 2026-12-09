import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { applyTyped, multiParts, pruneLocal, replyLabel } from "../../../src/systems/thread/model/ask-fields";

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

import { reconcile } from "../../../src/systems/thread/model/ask-fields";

describe("ask reconcile", () => {
	const opt = (v: string) => ({ label: v, value: v });
	const pc = (fields: unknown[], extra = {}) => ({ callId: "k", card: { tool: "ask", paged: true, fields, steps: [{ fields: (fields as { id: string }[]).map((f) => f.id) }] }, ...extra }) as never;
	it("a revised card keeps local answers that still fit, drops the ones that no longer do, and bound text from the server wins", () => {
		const fields = [
			{ id: "q1", label: "1", kind: "single", options: [opt("a"), opt("b")], allowOther: false },
			{ id: "q2", label: "2", kind: "single", options: [opt("x")], allowOther: false },
			{ id: "q3", label: "3", kind: "free-text" },
		];
		const out = reconcile(pc(fields, { draft: { q3: { value: "from server" } } }), { q1: { value: "b" }, q2: { value: "gone" }, q9: { value: "old" }, q3: { value: "local" } } as never);
		assert.deepEqual(out, { q1: { value: "b" }, q3: { value: "from server" } });
	});
	it("saved page answers fill gaps without overriding local ones", () => {
		const f = [{ id: "q1", label: "1", kind: "free-text" }, { id: "q2", label: "2", kind: "free-text" }];
		const out = reconcile(pc(f, { pageAnswers: { q1: { value: "saved" }, q2: { value: "saved2" } } }), { q1: { value: "mine" } } as never);
		assert.deepEqual(out, { q1: { value: "mine" }, q2: { value: "saved2" } });
	});

	it("pruneLocal drops typed text, answering, skips, errors and files of questions the revised card no longer has", () => {
		const out = pruneLocal(["q1", "q3"], { typed: { q1: "a", q2: "b" }, answering: "q2", skippedIds: new Set(["q2", "q3"]), inlineError: { q2: "x", q3: "y" }, files: new Map([["q1", 1], ["q2", 2]]) });
		assert.deepEqual(out.typed, { q1: "a" });
		assert.equal(out.answering, null);
		assert.deepEqual([...out.skippedIds], ["q3"]);
		assert.deepEqual(out.inlineError, { q3: "y" });
		assert.deepEqual([...out.files.keys()], ["q1"]);
	});
});

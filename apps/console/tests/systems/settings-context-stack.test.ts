import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildStack, windowFor } from "../../src/systems/settings/model/context-stack.ts";

const steps = [
	{ id: "system.header", label: "Header" },
	{ id: "system.identity", label: "Identity" },
	{ id: "request.wolf_memory", label: "Den memory" },
	{ id: "request.kb_access", label: "KB access" },
];
const p = (id: string, text: string, kind: string, extra: object = {}) => ({ id, label: id, text, kind, source: "default", ...extra }) as never;

describe("context stack model", () => {
	it("bands blocks in map order: system, per-request, tools, then conversation", () => {
		const s = buildStack(steps, [p("tool.a", "x".repeat(40), "tool"), p("system.header", "x".repeat(400), "system-block")]);
		assert.deepEqual(s.bands.map((b) => b.id), ["system", "request", "tools", "conversation"]);
		assert.deepEqual(s.bands[0]!.rows.map((r) => r.id), ["system.header", "system.identity"]);
		assert.deepEqual(s.bands[2]!.rows.map((r) => r.id), ["tool.a"]);
	});
	it("tags system blocks cached and request and conversation rows live", () => {
		const s = buildStack(steps, []);
		assert.equal(s.bands[0]!.rows[0]!.tag, "cached");
		assert.equal(s.bands[1]!.rows[0]!.tag, "live");
		assert.equal(s.bands[3]!.rows[0]!.tag, "live");
	});
	it("computes tokens as chars/4 and shares of the known total", () => {
		const s = buildStack(steps, [p("system.header", "x".repeat(300), "system-block"), p("request.wolf_memory", "x".repeat(100), "request-section")]);
		assert.equal(s.total, 100);
		assert.equal(s.bands[0]!.rows[0]!.tokens, 75);
		assert.equal(s.bands[0]!.rows[0]!.share, 0.75);
		assert.equal(s.bands[1]!.rows[0]!.share, 0.25);
	});
	it("keeps blocks missing from the catalog without a size or a prompt", () => {
		const s = buildStack(steps, [p("system.header", "abcd", "system-block")]);
		const id = s.bands[0]!.rows[1]!;
		assert.equal(id.tokens, null);
		assert.equal(id.openable, false);
		assert.equal(s.bands[0]!.rows[0]!.openable, true);
	});
	it("gives the conversation row no token count", () => {
		assert.equal(buildStack(steps, []).bands[3]!.rows[0]!.tokens, null);
	});
	it("reports sizes pending when no catalog is loaded", () => {
		assert.equal(buildStack(steps, null).total, null);
	});
	it("reads the window from the catalog and omits it when unknown", () => {
		const cat = [{ id: "m1", contextWindow: 200000 }, { id: "m2" }];
		assert.equal(windowFor(cat, "m1"), 200000);
		assert.equal(windowFor(cat, "m2"), null);
		assert.equal(windowFor(cat, "zz"), null);
		assert.equal(windowFor(undefined, "m1"), null);
	});
});

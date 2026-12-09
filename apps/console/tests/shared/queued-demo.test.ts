/** Seam: src/shared/chat-bar/queued-demo (queuedDemoRows): the dev-only sample rows stay off unless asked for. */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const { queuedDemoRows } = await import("../../src/shared/chat-bar/queued-demo.ts");
const mem = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (k: string) => mem.get(k) ?? null } });
afterEach(() => mem.clear());

describe("queuedDemoRows", () => {
	it("is empty when unset or out of range, and gives N sample rows when set", () => {
		assert.deepEqual(queuedDemoRows(), []);
		mem.set("wolfpack.dev.queuedDemo", "9");
		assert.deepEqual(queuedDemoRows(), []);
		mem.set("wolfpack.dev.queuedDemo", "2");
		assert.deepEqual(queuedDemoRows().map((r) => r.text), ["Also check whether hal finished the nightly sweep", "Questionnaire answers"]);
	});
});

/** Seam: systems/thread/model/status-panel: the collapsed summary line and the pin rows of the thread status panel. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { statusSummary } = await import("../../../src/systems/thread/model/status-panel.ts");

const feature = { featureId: "F", title: "Feat", shipped: 1, total: 3, label: "1/3 done", graph: { nodes: [], edges: [] }, boundId: "b" };
const ctx = (tokens: number, window: number | undefined, compacting = false) => ({ tokens, window, compactions: { count: 0 }, compacting });

describe("status panel summary", () => {
	it("joins context, feature progress and pin count", () => {
		assert.equal(statusSummary({ context: ctx(42_000, 200_000), feature, pinCount: 2 }), "21% context · 1/3 tasks done · 2 pins");
	});
	it("says compacting instead of a percentage", () => {
		assert.equal(statusSummary({ context: ctx(1, 100, true), feature: null, pinCount: 1 }), "Compacting · 1 pin");
	});
	it("home thread with nothing known keeps a stable line", () => {
		assert.equal(statusSummary({ context: null, feature: null, pinCount: 0 }), "Context unknown · no pins");
	});
	it("a missing window is an unknown percentage", () => {
		assert.equal(statusSummary({ context: ctx(5, undefined), feature: null, pinCount: 0 }), "Context unknown · no pins");
	});
});

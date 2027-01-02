/** Seam: systems/thread/model/status-panel: the collapsed summary line and the pin rows of the thread status panel. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { statusSummary } = await import("./status-panel.ts");

const feature = { featureId: "F", title: "Feat", shipped: 1, total: 3, label: "1/3 done", graph: { nodes: [], edges: [] }, boundId: "b" };
describe("status panel summary", () => {
  it("joins feature progress and pin count, and leaves context to the header", () => {
    assert.equal(statusSummary({ feature, pinCount: 2 }), "1/3 tasks done · 2 pins");
    assert.equal(statusSummary({ feature: null, pinCount: 1 }), "1 pin");
    assert.equal(statusSummary({ feature: null, pinCount: 0 }), "no pins");
  });
});

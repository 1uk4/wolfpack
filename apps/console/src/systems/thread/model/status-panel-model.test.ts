/** Seam: systems/thread/model/status-panel: the collapsed summary line and the pin rows of the thread status panel. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { statusSummary } = await import("./status-panel.ts");

const feature = { featureId: "F", title: "Feat", shipped: 1, total: 3, label: "1/3 done", graph: { nodes: [], edges: [] }, boundId: "b" };
// Matches ThreadContextSchema (packages/protocol): tokens, optional window/startAt/waitAt, compactions {count, lastAt?}, compacting.
const ctx = (tokens: number, window: number | undefined, compacting = false) => ({
  tokens,
  ...(window !== undefined ? { window } : {}),
  startAt: 80_000,
  waitAt: 190_000,
  compactions: { count: 1, lastAt: "2026-12-09T08:00:00.000Z" },
  compacting,
});

describe("status panel summary", () => {
  it("joins context, feature progress and pin count", () => {
    assert.equal(statusSummary({ context: ctx(42_000, 200_000), feature, pinCount: 2 }), "42k / 200k · 1/3 tasks done · 2 pins");
  });
  it("says compacting instead of a percentage", () => {
    assert.equal(statusSummary({ context: ctx(1, 100, true), feature: null, pinCount: 1 }), "Compacting · 1 pin");
  });
  it("home thread with nothing known keeps a stable line", () => {
    assert.equal(statusSummary({ context: null, feature: null, pinCount: 0 }), "Context unknown · no pins");
  });
  it("a missing window shows just the used tokens, and a million-token window reads 1M", () => {
    assert.equal(statusSummary({ context: ctx(150_000, undefined), feature, pinCount: 1 }), "150k tokens · 1/3 tasks done · 1 pin");
    assert.equal(statusSummary({ context: ctx(150_000, 1_000_000), feature: null, pinCount: 0 }), "150k / 1M · no pins");
    assert.equal(statusSummary({ context: ctx(184_200, 1_000_000), feature: null, pinCount: 0 }), "184k / 1M · no pins");
  });
});

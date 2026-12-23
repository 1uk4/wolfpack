import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { getExpanded, getPinnedViews, listPins, pin, pinView, resetPinStore, setExpanded, syncFramePins, syncObjectPins, unpin } from "./pin-store";

const store = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
};
const ids = (t: string) => listPins(t).map((p) => `${p.kind}:${p.id}`);

describe("pin store (wp.pins.v2)", () => {
  beforeEach(() => {
    store.clear();
    resetPinStore();
  });

  it("keeps only the newest checklist, decision and graph but many views, capped at 50", () => {
    pin("t", { kind: "checklist", id: "c1", pinnedBy: "agent" });
    pin("t", { kind: "checklist", id: "c2", pinnedBy: "agent" });
    for (let i = 0; i < 52; i++) pinView("t", { kind: "work", id: `w${i}` });
    const list = ids("t");
    assert.equal(list.filter((k) => k.startsWith("checklist:")).join(), "checklist:c2");
    assert.equal(getPinnedViews("t").length, 50);
    assert.equal(getPinnedViews("t")[0]!.id, "w2");
  });

  it("persists across a reload, with the expanded chip, and an owner dismissal holds until a newer rev", () => {
    syncObjectPins("t", [{ type: "checklist", id: "c1", rev: 1 }]);
    setExpanded("t", { kind: "checklist", id: "c1" });
    resetPinStore();
    assert.equal(getExpanded("t"), "checklist:c1");
    unpin("t", { kind: "checklist", id: "c1" });
    resetPinStore();
    syncObjectPins("t", [{ type: "checklist", id: "c1", rev: 1 }]);
    assert.deepEqual(ids("t"), []);
    syncObjectPins("t", [{ type: "checklist", id: "c1", rev: 2 }]);
    assert.deepEqual(ids("t"), ["checklist:c1"]);
  });

  it("applies pinned:false from the agent as a removal, and pinned:true with a higher pinRev revives a dismissal", () => {
    syncObjectPins("t", [{ type: "graph", id: "g", rev: 1 }]);
    syncObjectPins("t", [{ type: "graph", id: "g", rev: 1, pinned: false }]);
    assert.deepEqual(ids("t"), []);
    syncObjectPins("t", [{ type: "graph", id: "g", rev: 1 }]);
    unpin("t", { kind: "graph", id: "g" });
    syncObjectPins("t", [{ type: "graph", id: "g", rev: 1, pinned: true, pinRev: 1 }]);
    assert.deepEqual(ids("t"), ["graph:g"]);
  });

  it("a show_view frame pins once, an unpinned frame stays gone on replay, and a newer rev revives it", () => {
    syncFramePins("t", [{ id: "plan.html", rev: 1, title: "Plan" }]);
    assert.deepEqual(ids("t"), ["frame:plan.html"]);
    unpin("t", { kind: "frame", id: "plan.html" });
    syncFramePins("t", [{ id: "plan.html", rev: 1, title: "Plan" }]);
    assert.deepEqual(ids("t"), []);
    resetPinStore();
    syncFramePins("t", [{ id: "plan.html", rev: 1, title: "Plan" }]);
    assert.deepEqual(ids("t"), []);
    syncFramePins("t", [{ id: "plan.html", rev: 2, title: "Plan v2" }]);
    assert.deepEqual(getPinnedViews("t"), [{ kind: "frame", id: "plan.html", title: "Plan v2" }]);
  });

  it("migrates the old pinned-views key on the first read", () => {
    store.set("wp.pinned-views.v1", JSON.stringify({ t: [{ kind: "kb", id: "kb-1", title: "Notes" }] }));
    assert.deepEqual(getPinnedViews("t"), [{ kind: "kb", id: "kb-1", title: "Notes" }]);
  });
});

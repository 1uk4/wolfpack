/** Per-thread viewer stack (TH-22.2): open/back/close, persisted under wolfpack:viewer:<wolf>:<thread>, latest shown view (SH-09.1). */
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

const store = new Map<string, string>();
const localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
};
Object.assign(globalThis, { window: { addEventListener() {}, removeEventListener() {}, localStorage }, localStorage });
const vs = await import("./viewer-store.ts");

describe("viewer store", () => {
  beforeEach(() => {
    vs.flushViewer();
    vs.resetViewerCache();
    store.clear();
  });

  it("opens a view, pops it with back and closes the panel when the stack empties", () => {
    vs.openView("w", "w/t", { kind: "work", id: "a" });
    vs.openView("w", "w/t", { kind: "kb", id: "b" });
    vs.openView("w", "w/t", { kind: "kb", id: "b" });
    assert.deepEqual(
      vs.getViewerState("w", "w/t").stack.map((d) => d.id),
      ["a", "b"],
    );
    vs.backView("w", "w/t");
    assert.equal(vs.getViewerState("w", "w/t").open, true);
    vs.backView("w", "w/t");
    assert.deepEqual(vs.getViewerState("w", "w/t"), { stack: [], open: false });
  });

  it("keeps the stack on close and restores it from storage after a flush", () => {
    vs.openView("w", "w/t", { kind: "frame", id: "x.html", title: "X", wolf: "w", rev: 2 });
    vs.closeViewer("w", "w/t");
    vs.flushViewer();
    assert.ok(store.has("wolfpack:viewer:w:w/t"));
    vs.resetViewerCache();
    assert.deepEqual(vs.getViewerState("w", "w/t"), { stack: [{ kind: "frame", id: "x.html", title: "X", wolf: "w", rev: 2 }], open: false });
  });

  it("reports the latest shown view and clears it on close", () => {
    vs.openView("w", "w/t", { kind: "work", id: "a" });
    assert.equal(vs.getLatestShownView()?.id, "a");
    vs.closeViewer("w", "w/t");
    assert.equal(vs.getLatestShownView(), null);
  });

  it("keeps up to three panes, drops the oldest, and back/close act on the active pane", () => {
    const ids = (w = "p", t = "g") =>
      (vs.getViewerState(w, t).panes ?? [vs.getViewerState(w, t).stack]).map((st: readonly { id: string }[]) => st.map((d) => d.id));
    vs.openView("p", "g", { kind: "kb", id: "a" });
    vs.openView("p", "g", { kind: "kb", id: "b" });
    assert.deepEqual(ids(), [["a", "b"]]);
    vs.openViewInNewPane("p", "g", { kind: "work", id: "c" });
    assert.deepEqual(ids(), [["a", "b"], ["c"]]);
    vs.openView("p", "g", { kind: "work", id: "d" });
    assert.deepEqual(ids(), [
      ["a", "b"],
      ["c", "d"],
    ]);
    vs.openViewInNewPane("p", "g", { kind: "kb", id: "e" });
    vs.openViewInNewPane("p", "g", { kind: "kb", id: "f" });
    assert.deepEqual(ids(), [["c", "d"], ["e"], ["f"]]);
    assert.equal(vs.getViewerState("p", "g").active, 2);
    vs.closePane("p", "g", 2);
    assert.deepEqual(ids(), [["c", "d"], ["e"]]);
    assert.equal(vs.getViewerState("p", "g").stack[0]!.id, "e");
    vs.backView("p", "g", 0);
    assert.deepEqual(ids(), [["c"], ["e"]]);
  });

  it("closePane shifts the active index and old saved state without panes still parses", () => {
    const ids = () => (vs.getViewerState("q", "g").panes ?? [vs.getViewerState("q", "g").stack]).map((st: readonly { id: string }[]) => st.map((d) => d.id));
    vs.openView("q", "g", { kind: "kb", id: "a" });
    vs.openViewInNewPane("q", "g", { kind: "kb", id: "b" });
    vs.openViewInNewPane("q", "g", { kind: "kb", id: "c" });
    vs.closePane("q", "g", 0);
    assert.deepEqual(ids(), [["b"], ["c"]]);
    assert.equal(vs.getViewerState("q", "g").active, 1);
    vs.closePane("q", "g", 1);
    assert.deepEqual(
      vs.getViewerState("q", "g").stack.map((d) => d.id),
      ["b"],
    );
    assert.equal(vs.getViewerState("q", "g").panes, undefined);
    store.set("wolfpack:viewer:q:old", JSON.stringify({ stack: [{ kind: "kb", id: "z" }], open: true }));
    assert.deepEqual(vs.getViewerState("q", "old"), { stack: [{ kind: "kb", id: "z" }], open: true });
  });
});

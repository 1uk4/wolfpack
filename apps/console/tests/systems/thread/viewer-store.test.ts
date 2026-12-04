/** Per-thread viewer stack (TH-22.2): open/back/close, persisted under wolfpack:viewer:<wolf>:<thread>, latest shown view (SH-09.1). */
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

const store = new Map<string, string>();
const localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
Object.assign(globalThis, { window: { addEventListener() {}, removeEventListener() {}, localStorage }, localStorage });
const vs = await import("../../../src/systems/thread/model/viewer-store.ts");

describe("viewer store", () => {
	beforeEach(() => { vs.flushViewer(); vs.resetViewerCache(); store.clear(); });

	it("opens a view, pops it with back and closes the panel when the stack empties", () => {
		vs.openView("w", "w/t", { kind: "work", id: "a" });
		vs.openView("w", "w/t", { kind: "kb", id: "b" });
		vs.openView("w", "w/t", { kind: "kb", id: "b" });
		assert.deepEqual(vs.getViewerState("w", "w/t").stack.map((d) => d.id), ["a", "b"]);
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
});

/** show_view arrivals (TH-20.8, TH-22.5): history never opens a view, a new live one does, a higher rev refreshes, frames use the thread's wolf. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { shouldOpenOnArrival, viewArrivals } from "./view-arrivals.ts";

const v = (objectId: string, rev: number, data: unknown) => ({ type: "view", objectId, rev, data });

describe("view arrivals", () => {
  it("history replay marks views seen and returns none; a later live one is returned once", () => {
    const seen = new Set<string>();
    assert.deepEqual(viewArrivals([v("o1", 1, { kind: "work", id: "w1" })], seen, false, "w"), []);
    const live = [v("o1", 1, { kind: "work", id: "w1" }), v("o2", 1, { kind: "kb", id: "k1", title: "K" })];
    assert.deepEqual(viewArrivals(live, seen, true, "w"), [{ kind: "kb", id: "k1", title: "K" }]);
    assert.deepEqual(viewArrivals(live, seen, true, "w"), []);
  });
  it("a higher rev of the same object arrives again, and a frame carries the thread's wolf and rev", () => {
    const seen = new Set<string>();
    viewArrivals([v("f", 1, { kind: "frame", path: "a.html" })], seen, false, "mine");
    assert.deepEqual(viewArrivals([v("f", 2, { kind: "frame", path: "a.html", wolf: "evil" })], seen, true, "mine"), [
      { kind: "frame", id: "a.html", wolf: "mine", rev: 2 },
    ]);
  });
  it("a host that does not allow a kind never receives its arrival (TH-22.4)", () => {
    const seen = new Set<string>();
    const host = { allowedKinds: ["work"] as const };
    const live = [v("o1", 1, { kind: "kb", id: "k1" }), v("o2", 1, { kind: "work", id: "w1" })];
    assert.deepEqual(viewArrivals(live, seen, true, "w", host), [{ kind: "work", id: "w1" }]);
  });
  it("opens only a new view on the on-screen thread at 768px or wider", () => {
    assert.equal(shouldOpenOnArrival({ isNew: true, onScreen: true, viewportWide: true }), true);
    assert.equal(shouldOpenOnArrival({ isNew: true, onScreen: false, viewportWide: true }), false);
    assert.equal(shouldOpenOnArrival({ isNew: true, onScreen: true, viewportWide: false }), false);
    assert.equal(shouldOpenOnArrival({ isNew: false, onScreen: true, viewportWide: true }), false);
  });
});

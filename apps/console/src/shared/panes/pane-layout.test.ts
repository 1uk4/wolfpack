/** Seam: src/shared/panes (layout reducer, URL codec, persistence precedence). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { openAt, backInPane, closePane, focusPane, MAX_PANES, openInOther, setFull, setRatio, singlePane, swapPanes, type Layout } from "./layout.ts";
import { draggedRoute } from "./route-drag.ts";
import { initialLayout, loadLayout, saveLayout } from "./store.ts";
import { formatLayout, parseLayout } from "./url.ts";

function mem(): Pick<Storage, "getItem" | "setItem" | "removeItem"> {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
}

describe("pane URL", () => {
  it("keeps a single pane as the plain legacy hash and decodes legacy hashes to one full pane", () => {
    const l = parseLayout("#/work?id=x");
    assert.deepEqual(noIds(l!), noIds(singlePane("/work?id=x")));
    assert.equal(formatLayout(l!), "#/work?id=x");
    assert.equal(parseLayout("#/"), null);
  });
  it("round-trips two panes with awkward characters, ratio, full and focus", () => {
    const l = { ...openInOther(singlePane("/work?id=a~b&c=d"), 0, "/kb?q=1&x=2"), ratio: 0.62, full: 1, focus: 0 };
    const hash = formatLayout(l);
    assert.equal(hash, "#/~p=%2Fwork%3Fid%3Da%7Eb%26c%3Dd~%2Fkb%3Fq%3D1%26x%3D2&r=0.62&f=1&o=0");
    assert.deepEqual(noIds(parseLayout(hash)!), noIds(l));
  });
  it("drops panes beyond the cap, clamps a wild ratio; a broken multi hash is null", () => {
    const l = parseLayout("#/~p=%2Fa~%2Fb~%2Fc&r=9&o=7");
    assert.equal(l?.panes.length, MAX_PANES);
    assert.equal(l?.ratio, 0.85);
    assert.equal(l?.focus, 0);
    assert.equal(parseLayout("#/~r=0.5"), null);
  });
});

describe("pane reducer", () => {
  it("opens a link in a second pane, then in the other pane with back history", () => {
    const one = singlePane("/a");
    const two = openInOther(one, 0, "/b");
    assert.deepEqual(
      two.panes.map((p) => p.route),
      ["/a", "/b"],
    );
    assert.equal(two.focus, 1);
    assert.equal(two.full, 1);
    const three = openInOther(two, 1, "/c");
    assert.deepEqual(
      three.panes.map((p) => p.route),
      ["/c", "/b"],
    );
    assert.equal(three.focus, 0);
    assert.deepEqual(three.panes[0]?.history, ["/a"]);
    assert.equal(backInPane(three, 0).panes[0]?.route, "/a");
    assert.equal(backInPane(one, 0), one);
  });
  it("clamps ratio, closes with index repair, never closes the last pane, swaps with focus", () => {
    const two = openInOther(singlePane("/a"), 0, "/b");
    assert.equal(setRatio(two, 0.01).ratio, 0.15);
    assert.equal(setRatio(two, 2).ratio, 0.85);
    const closed = closePane(setFull(two, 1), 0);
    assert.deepEqual(
      closed.panes.map((p) => p.route),
      ["/b"],
    );
    assert.equal(closed.focus, 0);
    assert.equal(closed.full, 0);
    assert.equal(closePane(closed, 0), closed);
    const sw = swapPanes(focusPane(two, 1), 0, 1);
    assert.deepEqual(
      sw.panes.map((p) => p.route),
      ["/b", "/a"],
    );
    assert.equal(sw.focus, 0);
  });
});

/** Pane ids are fresh per layout built; compare everything else. */
const noIds = (l: Layout) => ({ ...l, panes: l.panes.map(({ route, history }) => ({ route, history })) });

describe("initial layout", () => {
  it("prefers the hash, then the stored layout, then the default route alone", () => {
    const store = mem();
    assert.deepEqual(noIds(initialLayout("", store, "/thread")), noIds(singlePane("/thread")));
    const saved = { ...openInOther(singlePane("/a"), 0, "/b"), ratio: 0.4, full: null, focus: 1 };
    saveLayout(store, saved);
    assert.deepEqual(noIds(initialLayout("#/", store, "/thread")), noIds(saved));
    assert.deepEqual(noIds(initialLayout("#/work", store, "/thread")), noIds(singlePane("/work")));
  });
});

describe("stored layouts and the nav regroup", () => {
  it("redirects old routes in a stored layout and merges panes that land on the same route", () => {
    const store = mem();
    store.setItem("wolfpack.layout.v1", JSON.stringify({ v: 1, routes: ["/graph", "/kb", "/usage"], ratio: 0.5, full: null, focus: 2 }));
    const l = loadLayout(store)!;
    assert.deepEqual(
      l.panes.map((p) => p.route),
      ["/kb", "/settings?tab=usage"],
    );
    assert.equal(l.focus, 1);
    assert.equal(initialLayout("", mem(), "/memory").panes[0]!.route, "/kb?tab=memory");
  });
});

describe("openAt (drop on the main area)", () => {
  it("splits a single pane: the new pane goes on the dropped side, focused, not full screen", () => {
    const one = singlePane("/work?id=a");
    const left = openAt(one, "left", "/kb");
    assert.deepEqual(
      left.panes.map((p) => p.route),
      ["/kb", "/work?id=a"],
    );
    assert.equal(left.focus, 0);
    assert.equal(left.full, null);
    const right = openAt(one, "right", "/kb");
    assert.deepEqual(
      right.panes.map((p) => p.route),
      ["/work?id=a", "/kb"],
    );
    assert.equal(right.focus, 1);
    assert.equal(right.full, null);
  });
  it("with two panes it navigates the pane on that side, keeping its back history, and leaves full screen", () => {
    const two = { ...openInOther(singlePane("/a"), 0, "/b"), full: 1 };
    const l = openAt(two, "left", "/c");
    assert.deepEqual(
      l.panes.map((p) => p.route),
      ["/c", "/b"],
    );
    assert.deepEqual(l.panes[0]!.history, ["/a"]);
    assert.equal(l.full, null);
    assert.equal(l.focus, 0);
  });
});

describe("openAt ratio and cap", () => {
  it("a split takes the ratio it is given", () => {
    assert.equal(openAt(singlePane("/a"), "right", "/b", 0.7).ratio, 0.7);
  });
  it("at the cap on the right it navigates the right pane, keeping history", () => {
    const two = { ...openInOther(singlePane("/a"), 0, "/b"), full: 0 };
    const l = openAt(two, "right", "/c");
    assert.deepEqual(
      l.panes.map((p) => p.route),
      ["/a", "/c"],
    );
    assert.deepEqual(l.panes[1]!.history, ["/b"]);
    assert.equal(l.focus, 1);
    assert.equal(l.full, null);
  });
});

describe("draggedRoute", () => {
  const dt = (v: string) => ({ getData: () => v });
  it("accepts a hash route and rejects protocol-relative and scheme payloads", () => {
    assert.equal(draggedRoute(dt("/work?id=3")), "/work?id=3");
    assert.equal(draggedRoute(dt("//evil.example/x")), null);
    assert.equal(draggedRoute(dt("/x?u=javascript:alert(1)")), null);
  });
});

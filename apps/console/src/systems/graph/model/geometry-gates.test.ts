/** Pure geometry, zoom gates and the commit scheduler of the graph map (no DOM). */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { boundsOf, cameraFramesWorld, edgeGeometry, fitTransform, pickNearest, rgbaFromHex } from "./geometry.ts";
import { clamp01, labelAlpha, sectionAlpha, zoomRatioOf } from "./zoom-gates.ts";
import { createCommitScheduler } from "./commit-scheduler.ts";

describe("zoom gates", () => {
  test("zoomRatioOf is fit scale over current scale", () => {
    assert.equal(zoomRatioOf(2, 4), 0.5);
    assert.equal(zoomRatioOf(3, 1.5), 2);
  });

  test("clamp01 limits to the unit interval", () => {
    assert.equal(clamp01(-3), 0);
    assert.equal(clamp01(0.4), 0.4);
    assert.equal(clamp01(7), 1);
  });

  test("labels fade out over half the gate beyond it", () => {
    const at = (ratio: number, gate: number) => labelAlpha(ratio, gate);
    assert.deepEqual(
      [0.5, 0.25, 0.625, 0.75, 2].map((r) => at(r, 0.5)),
      [1, 1, 0.5, 0, 0],
    );
    assert.deepEqual(
      [4, 5, 6].map((r) => at(r, 4)),
      [1, 0.5, 0],
    );
  });

  test("sections fade IN as you zoom into them and are hidden zoomed out", () => {
    // Smaller ratio = zoomed in. Same threshold and span as the labels.
    assert.equal(sectionAlpha(0.25, 0.5), 1); // zoomed in: fully visible
    assert.equal(sectionAlpha(0.5, 0.5), 1); // at the threshold
    assert.equal(sectionAlpha(0.625, 0.5), 0.5); // mid-fade
    assert.equal(sectionAlpha(0.75, 0.5), 0); // one span out: gone
    assert.equal(sectionAlpha(2, 0.5), 0); // zoomed out: hidden
  });
});

describe("fitTransform", () => {
  test("fits the bbox with an 80px margin and centres it", () => {
    const t = fitTransform({ minX: -50, maxX: 50, minY: -25, maxY: 25 }, 500, 300);
    assert.ok(Math.abs(t.k - 4.2) < 1e-9);
    assert.ok(Math.abs(t.x - 250) < 1e-9 && Math.abs(t.y - 150) < 1e-9);
  });

  test("a smaller margin frames tighter", () => {
    const t = fitTransform({ minX: -50, maxX: 50, minY: -25, maxY: 25 }, 500, 300, 40);
    assert.ok(Math.abs(t.k - 4.6) < 1e-9);
  });

  test("a single point does not divide by zero", () => {
    const t = fitTransform({ minX: 3, maxX: 3, minY: 3, maxY: 3 }, 500, 300);
    assert.ok(Number.isFinite(t.k) && Number.isFinite(t.x) && Number.isFinite(t.y));
  });
});

describe("cameraFramesWorld (a stored camera that shows nothing must not be trusted)", () => {
  const bbox = { minX: -900, maxX: 900, minY: -900, maxY: 900 };
  test("a camera looking at the world frames it; one looking far away does not", () => {
    // k=0.2 in a 400x800 viewport sees world x in [-1000, 1000] for x=200.
    assert.equal(cameraFramesWorld({ k: 0.2, x: 200, y: 400 }, bbox, 400, 800), true);
    // Same zoom, panned so the viewport covers world x in [20000, 22000]: blank.
    assert.equal(cameraFramesWorld({ k: 0.2, x: -4000, y: 400 }, bbox, 400, 800), false);
  });
  test("a sliver of the bbox at the viewport edge does not count", () => {
    // Viewport covers world x in [890, 2890] (k=0.2, x=-178): 10 units of a 1800-wide bbox.
    assert.equal(cameraFramesWorld({ k: 0.2, x: -178, y: 400 }, bbox, 400, 800), false);
  });
  test("a non-positive or non-finite zoom frames nothing", () => {
    assert.equal(cameraFramesWorld({ k: 0, x: 200, y: 400 }, bbox, 400, 800), false);
    assert.equal(cameraFramesWorld({ k: -1, x: 200, y: 400 }, bbox, 400, 800), false);
    assert.equal(cameraFramesWorld({ k: Number.NaN, x: 200, y: 400 }, bbox, 400, 800), false);
  });
  test("a zero-size bbox (one node) is framed only when it is on screen", () => {
    const point = { minX: 0, maxX: 0, minY: 0, maxY: 0 };
    assert.equal(cameraFramesWorld({ k: 1, x: 100, y: 100 }, point, 400, 800), true); // in a corner
    assert.equal(cameraFramesWorld({ k: 1, x: -500, y: 100 }, point, 400, 800), false);
  });
});

describe("edgeGeometry (plain segments, no arrowheads)", () => {
  test("the segment is trimmed to clear both discs", () => {
    const g = edgeGeometry({ x: 0, y: 0 }, { x: 100, y: 0 }, 6, 4)!;
    assert.ok(Math.abs(g.from.x - 6) < 1e-9 && Math.abs(g.from.y) < 1e-9);
    assert.ok(Math.abs(g.to.x - 96) < 1e-9 && Math.abs(g.to.y) < 1e-9);
  });
  test("trimming follows the direction of a diagonal edge", () => {
    const g = edgeGeometry({ x: 0, y: 0 }, { x: 60, y: 80 }, 10, 10)!; // len 100, dir (0.6, 0.8)
    assert.ok(Math.abs(g.from.x - 6) < 1e-9 && Math.abs(g.from.y - 8) < 1e-9);
    assert.ok(Math.abs(g.to.x - 54) < 1e-9 && Math.abs(g.to.y - 72) < 1e-9);
  });
  test("null for coincident or overlapping discs (never a NaN or backwards line)", () => {
    assert.equal(edgeGeometry({ x: 5, y: 5 }, { x: 5, y: 5 }, 6, 6), null);
    assert.equal(edgeGeometry({ x: 0, y: 0 }, { x: 10, y: 0 }, 6, 6), null);
  });
});

describe("pickNearest", () => {
  const nodes = [
    { id: "a", x: 10, y: 10 },
    { id: "b", x: 50, y: 50 },
    { id: "c", x: 90, y: 10 },
  ];
  test("picks the node closest to the point within the pad", () => {
    assert.equal(pickNearest(nodes, 12, 12, 16)?.id, "a");
    assert.equal(pickNearest(nodes, 48, 52, 16)?.id, "b");
    assert.equal(pickNearest(nodes, 88, 8, 16)?.id, "c");
    assert.equal(pickNearest(nodes, 28, 18, 25)?.id, "a");
  });
  test("nothing within the pad, or no nodes, picks nothing", () => {
    assert.equal(pickNearest(nodes, 30, 40, 3), null);
    assert.equal(pickNearest([], 0, 0, 10), null);
  });
  test("a tie goes to the first node", () => {
    const twins = [
      { id: "first", x: 0, y: 0 },
      { id: "second", x: 0, y: 0 },
    ];
    assert.equal(pickNearest(twins, 1, 0, 10)?.id, "first");
  });
  test("distance is measured from the disc EDGE: a big node is hit across its body", () => {
    const big = [{ id: "dom", x: 0, y: 0, r: 30 }];
    assert.equal(pickNearest(big, 28, 0, 10)?.id, "dom", "inside the disc");
    assert.equal(pickNearest(big, 38, 0, 10)?.id, "dom", "within the pad of the edge");
    assert.equal(pickNearest(big, 45, 0, 10), null, "beyond the pad");
  });
  test("a small node on top of a big neighbour's pad is still pickable", () => {
    const mixed = [
      { id: "big", x: 0, y: 0, r: 30 },
      { id: "small", x: 36, y: 0, r: 2 },
    ];
    assert.equal(pickNearest(mixed, 36, 0, 10)?.id, "small", "dead on the small disc");
    assert.equal(pickNearest(mixed, 31, 0, 10)?.id, "big", "just outside the big disc edge");
  });
});

describe("rgbaFromHex", () => {
  test("turns #rrggbb and an alpha into an rgba() string", () => {
    assert.equal(rgbaFromHex("#ff8000", 0.5), "rgba(255,128,0,0.5)");
  });
  test("an unreadable colour falls back to grey instead of NaN", () => {
    assert.equal(rgbaFromHex("nope", 1), "rgba(136,136,136,1)");
  });
});

describe("createCommitScheduler (flush on replace / destroy)", () => {
  function fake() {
    let next = 1;
    const timers = new Map<number, () => void>();
    return {
      timers,
      api: {
        set: (fn: () => void) => {
          timers.set(next, fn);
          return next++;
        },
        clear: (h: unknown) => void timers.delete(h as number),
      },
      fire: () => [...timers.values()].forEach((f) => f()),
    };
  }

  test("schedule runs once when the timer fires; rescheduling restarts it", () => {
    const f = fake();
    let runs = 0;
    const s = createCommitScheduler(250, () => runs++, f.api);
    s.schedule();
    s.schedule();
    assert.equal(f.timers.size, 1);
    f.fire();
    assert.equal(runs, 1);
    assert.equal(s.pending(), false);
  });

  test("flush runs a pending commit immediately and disarms the timer", () => {
    const f = fake();
    let runs = 0;
    const s = createCommitScheduler(250, () => runs++, f.api);
    s.schedule();
    s.flush();
    assert.equal(runs, 1);
    assert.equal(f.timers.size, 0);
    s.flush(); // nothing pending → no second run
    assert.equal(runs, 1);
  });

  test("cancel drops the pending commit without running it", () => {
    const f = fake();
    let runs = 0;
    const s = createCommitScheduler(250, () => runs++, f.api);
    s.schedule();
    s.cancel();
    s.flush();
    assert.equal(runs, 0);
  });
});

describe("boundsOf", () => {
  test("ignores non-finite and runaway points so one bad body cannot shrink the framing", () => {
    const b = boundsOf([
      { x: -10, y: 5 },
      { x: 40, y: 20 },
      { x: -667450, y: 858122 },
      { x: Number.NaN, y: 0 },
    ]);
    assert.deepEqual(b, { minX: -10, maxX: 40, minY: 5, maxY: 20 });
    assert.equal(boundsOf([{ x: Infinity, y: 0 }]), null);
  });

  test("ignores a body that flew far from the crowd even when it is under the hard cap", () => {
    const pts = Array.from({ length: 100 }, (_, i) => ({ x: (i % 10) * 100 - 450, y: Math.floor(i / 10) * 100 - 450 }));
    const b = boundsOf([...pts, { x: 60000, y: -45000 }]);
    assert.deepEqual(b, { minX: -450, maxX: 450, minY: -450, maxY: 450 });
  });
});

/** Seam: src/systems/thread/model/pan-zoom (pure viewport math for the plan graph and the diagram overlay). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fitFloorView, fitGraphView, fitZoomFor, naturalSizeOf, wheelZoomFactor, zoomedGraphView } from "./pan-zoom.ts";

describe("pan-zoom model", () => {
  it("fits a box to the viewport with 16px padding, capped at 1.5, floored at 0.02", () => {
    assert.equal(fitZoomFor({ w: 100, h: 100 }, { w: 416, h: 416 }), 1.5);
    assert.equal(fitZoomFor({ w: 800, h: 400 }, { w: 416, h: 416 }), 0.5);
    assert.equal(fitZoomFor({ w: 800, h: 400 }, { w: 0, h: 416 }), 1);
    assert.equal(fitZoomFor({ w: 1e9, h: 1e9 }, { w: 416, h: 416 }), 0.02);
  });
  it("centres a fitted box", () => {
    assert.deepEqual(fitGraphView({ w: 200, h: 100 }, { w: 416, h: 316 }, 1), { zoom: 1, x: 108, y: 108 });
  });
  it("zooms about a fixed focus, clamps at 4, and returns the same object when nothing changes", () => {
    const box = { w: 200, h: 100 },
      vp = { w: 416, h: 316 };
    const v = zoomedGraphView({ zoom: 1, x: 0, y: 0 }, 2, 0.1, { x: 100, y: 50 }, box, vp);
    assert.deepEqual(v, { zoom: 2, x: -100, y: -50 });
    const top = zoomedGraphView(v, 10, 0.1, { x: 0, y: 0 }, box, vp);
    assert.equal(top.zoom, 4);
    assert.equal(zoomedGraphView(top, 2, 0.1, { x: 0, y: 0 }, box, vp), top);
  });
  it("zooming out to the floor gives the centred fit, and stays there below it", () => {
    const box = { w: 200, h: 100 },
      vp = { w: 416, h: 316 };
    const out = zoomedGraphView({ zoom: 1, x: 5, y: 5 }, 0.1, 0.5, { x: 0, y: 0 }, box, vp);
    assert.deepEqual(out, { zoom: 0.5, x: 158, y: 133 });
    const below = zoomedGraphView({ zoom: 0.3, x: 0, y: 0 }, 0.9, 0.5, { x: 0, y: 0 }, box, vp);
    assert.equal(below.zoom, 0.5);
  });
  it("fitFloorView fits by height under the floor, centres when it fits, and survives degenerate input", () => {
    const wide = fitFloorView({ w: 2000, h: 100 }, { w: 400, h: 300 }, 0.5);
    assert.equal(wide.zoom, 1);
    assert.equal(wide.x, 8);
    assert.deepEqual(fitFloorView({ w: 100, h: 100 }, { w: 400, h: 300 }, 0.5), { zoom: 1, x: 150, y: 100 });
    assert.deepEqual(fitFloorView({ w: 0, h: 0 }, { w: 400, h: 300 }, 0.5), { zoom: 1, x: 0, y: 0 });
  });
  it("wheel factor is exp(-dy*0.0015), line mode ×16", () => {
    assert.ok(Math.abs(wheelZoomFactor(-100, 0) - 1.162) < 0.001);
    assert.ok(Math.abs(wheelZoomFactor(100, 0) - 0.861) < 0.001);
    assert.equal(wheelZoomFactor(-1, 1), wheelZoomFactor(-16, 0));
  });
  it("reads natural size from viewBox, then width/height, then 600x400", () => {
    assert.deepEqual(naturalSizeOf('<svg viewBox="0 0 300 150">'), { w: 300, h: 150 });
    assert.deepEqual(naturalSizeOf('<svg width="120px" height="80">'), { w: 120, h: 80 });
    assert.deepEqual(naturalSizeOf("garbage"), { w: 600, h: 400 });
  });
});

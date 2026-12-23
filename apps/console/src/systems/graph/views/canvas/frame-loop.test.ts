/** The frame loop: one rAF, idle when nothing moves, overlay frame floor, base-cache decision and hover fade (no DOM). */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { advanceHover, baseCacheKey, canReuseBase, createFrameLoop, createHover, HOVER_FADE_MS, setHover, type FrameHooks } from "./frame-loop.ts";

function rig(over: Partial<FrameHooks> = {}) {
  let clock = 1000;
  const queue = new Map<number, () => void>();
  let next = 1;
  const draws: boolean[] = [];
  const hooks: FrameHooks = {
    requestFrame: (cb) => {
      queue.set(next, () => cb(clock));
      return next++;
    },
    cancelFrame: (h) => void queue.delete(h),
    now: () => clock,
    advanceZoom: () => false,
    advanceHover: () => false,
    advanceSim: () => false,
    overlayStep: () => {},
    overlayNeedsFrames: () => false,
    pulsesAnimate: () => false,
    labelsNeedFrames: () => false,
    overlayMinFrameMs: () => 0,
    draw: (force) => {
      draws.push(force);
      loop.beginDraw(force);
    },
    ...over,
  };
  const loop = createFrameLoop(hooks);
  const frame = (advance = 16) => {
    clock += advance;
    const [h, fn] = [...queue.entries()][0]!;
    queue.delete(h);
    fn();
  };
  return { loop, queue, draws, frame, hooks };
}

describe("frame loop timing and faults", () => {
  test("the first frame after idle steps by one nominal frame, not the whole gap", () => {
    const dts: number[] = [];
    const r = rig({ advanceHover: (dt) => (dts.push(dt), false) });
    r.loop.markDirty();
    r.frame(16);
    r.loop.markDirty();
    r.frame(5000);
    assert.deepEqual(dts, [16, 16]);
  });

  test("a throwing step reports the error but the loop recovers on the next frame", () => {
    let boom = true;
    const r = rig({
      draw: (force) => {
        if (boom) {
          boom = false;
          throw new Error("draw failed");
        }
        r.draws.push(force);
      },
    });
    r.loop.markDirty();
    assert.throws(() => r.frame(), /draw failed/);
    assert.equal(r.queue.size, 1); // a retry is queued
    r.frame();
    assert.equal(r.draws.length, 1);
    assert.equal(r.queue.size, 0);
  });
});

describe("frame loop", () => {
  test("nothing is scheduled while idle, and an idle frame schedules nothing further", () => {
    const r = rig();
    assert.equal(r.queue.size, 0);
    r.loop.markDirty();
    r.loop.markDirty();
    assert.equal(r.queue.size, 1); // one rAF however many requests
    r.frame();
    assert.equal(r.draws.length, 1);
    assert.equal(r.queue.size, 0);
  });

  test("keeps running while the sim animates and stops after the settle frame is drawn full", () => {
    let sim = true;
    const r = rig({ advanceSim: () => sim });
    r.loop.markDirty();
    r.frame();
    assert.equal(r.queue.size, 1);
    sim = false;
    r.frame();
    assert.deepEqual(r.draws, [true, true]); // the frame after an animated one is full, so the settle lands
    assert.equal(r.queue.size, 0);
  });

  test("after destroy nothing schedules and a pending frame is cancelled", () => {
    const r = rig();
    r.loop.markDirty();
    r.loop.destroy();
    assert.equal(r.queue.size, 0);
    r.loop.markDirty();
    r.loop.requestRedraw();
    assert.equal(r.queue.size, 0);
  });

  test("overlay-only frames are capped by the overlay's frame floor", () => {
    const r = rig({ overlayNeedsFrames: () => true, overlayMinFrameMs: () => 50 });
    r.loop.requestRedraw();
    r.frame(); // first frame draws
    assert.equal(r.draws.length, 1);
    r.frame(16);
    r.frame(16);
    assert.equal(r.draws.length, 1); // 32 ms since the last draw: held back
    assert.equal(r.queue.size, 1); // but the loop is still running
    r.frame(40);
    assert.equal(r.draws.length, 2);
  });

  test("a pending base change is never held back by the floor", () => {
    const r = rig({ overlayNeedsFrames: () => true, overlayMinFrameMs: () => 50 });
    r.loop.requestRedraw();
    r.frame();
    r.loop.markDirty();
    r.frame(16);
    assert.equal(r.draws.length, 2);
  });
});

describe("base cache", () => {
  const parts = { tx: 1, ty: 2, k: 3, dpr: 2, pxW: 800, pxH: 600, geoVersion: 4, regionVersion: 5, hoverId: "n", hoverFade: 0.5, pulseCount: 0 };

  test("is reused only when the base is fresh, the sim is at rest and the key matches", () => {
    const key = baseCacheKey(parts);
    assert.equal(canReuseBase({ hasLayer: true, stale: false, simActive: false, key, lastKey: key }), true);
    assert.equal(canReuseBase({ hasLayer: true, stale: true, simActive: false, key, lastKey: key }), false);
    assert.equal(canReuseBase({ hasLayer: true, stale: false, simActive: true, key, lastKey: key }), false);
    assert.equal(canReuseBase({ hasLayer: false, stale: false, simActive: false, key, lastKey: key }), false);
  });

  test("the key changes with each thing the base reads", () => {
    const base = baseCacheKey(parts);
    for (const change of [
      { tx: 9 },
      { k: 4 },
      { dpr: 1 },
      { pxW: 801 },
      { geoVersion: 5 },
      { regionVersion: 6 },
      { hoverId: "m" },
      { hoverFade: 0.6 },
      { pulseCount: 1 },
    ]) {
      assert.notEqual(baseCacheKey({ ...parts, ...change }), base, JSON.stringify(change));
    }
  });
});

describe("hover fade", () => {
  const node = { id: "n" };

  test("takes 180 ms to fade in, then stops animating", () => {
    const h = createHover<typeof node>();
    setHover(h, node);
    assert.equal(advanceHover(h, HOVER_FADE_MS / 3), true);
    assert.ok(Math.abs(h.fade - 1 / 3) < 1e-9);
    advanceHover(h, HOVER_FADE_MS / 3);
    assert.equal(advanceHover(h, HOVER_FADE_MS / 3), false);
    assert.equal(h.fade, 1);
  });

  test("the node outlives its hover id until the fade ends", () => {
    const h = createHover<typeof node>();
    setHover(h, node);
    advanceHover(h, 500);
    setHover(h, null);
    assert.equal(h.id, null);
    assert.equal(h.node, node);
    advanceHover(h, 90);
    assert.equal(h.node, node);
    advanceHover(h, 90);
    assert.equal(h.node, null);
  });

  test("reversing mid-fade glides from the current value", () => {
    const h = createHover<typeof node>();
    setHover(h, node);
    advanceHover(h, 90); // 0.5
    setHover(h, null);
    advanceHover(h, 45);
    assert.ok(Math.abs(h.fade - 0.25) < 1e-9);
  });
});

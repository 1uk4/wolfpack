/** The camera collaborator: transform limits, wheel ease, pinch, fit and resize (no DOM). */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  applyWheel,
  backingSize,
  createCameraState,
  effectiveDpr,
  fit,
  pinch,
  refreshFitZoom,
  resize,
  setTransform,
  stepZoom,
  userCamera,
  worldToScreen,
} from "./camera-engine.ts";

function camera(w = 500, h = 300) {
  const moves: { k: number; x: number; y: number }[] = [];
  let dirty = 0;
  const s = createCameraState({ onCameraMove: (c) => moves.push({ k: c.k, x: c.x, y: c.y }), markDirty: () => dirty++ });
  s.w = w;
  s.h = h;
  return { s, moves, dirtied: () => dirty };
}
const BOX = { minX: -50, maxX: 50, minY: -25, maxY: 25 };

describe("camera transform", () => {
  test("maps a world point as world * k + translate", () => {
    assert.deepEqual(worldToScreen({ k: 3.5, x: 120, y: -40 }, { x: 7, y: 9 }), { x: 7 * 3.5 + 120, y: 9 * 3.5 - 40 });
  });

  test("clamps k to [0.02, 40], reports every change and marks the frame dirty", () => {
    const { s, moves, dirtied } = camera();
    setTransform(s, { k: 900, x: 1, y: 2 });
    assert.equal(s.transform.k, 40);
    setTransform(s, { k: 0.0001, x: 1, y: 2 });
    assert.equal(s.transform.k, 0.02);
    assert.equal(moves.length, 2);
    assert.equal(dirtied(), 2);
  });
});

describe("fit", () => {
  test("fits a ±50 by ±25 box into 500x300 at k 4.2, centred, and stores kFit", () => {
    const { s } = camera();
    fit(s, BOX);
    assert.deepEqual(s.transform, { k: 4.2, x: 250, y: 150 });
    assert.equal(s.kFit, 4.2);
    assert.equal(s.hasFit, true);
  });

  test("is skipped without nodes or under a 10 px viewport", () => {
    const { s } = camera(9, 300);
    fit(s, BOX);
    assert.equal(s.hasFit, false);
    const empty = camera();
    fit(empty.s, null);
    assert.equal(empty.s.hasFit, false);
  });

  test("a tiny but laid-out viewport still yields a clamped, positive k", () => {
    const { s } = camera(60, 60);
    fit(s, BOX);
    assert.equal(s.transform.k, 0.02);
  });

  test("refreshFitZoom updates kFit without moving the camera", () => {
    const { s } = camera();
    setTransform(s, { k: 2, x: 5, y: 6 });
    refreshFitZoom(s, BOX);
    assert.equal(s.kFit, 4.2);
    assert.deepEqual(s.transform, { k: 2, x: 5, y: 6 });
  });
});

describe("wheel", () => {
  test("zooms about the cursor, easing so the cursor point stays fixed", () => {
    const { s } = camera();
    setTransform(s, { k: 2, x: 100, y: 50 });
    const cursor = { x: 300, y: 120 };
    const worldBefore = { x: (cursor.x - 100) / 2, y: (cursor.y - 50) / 2 };
    applyWheel(s, { deltaY: -100, deltaMode: 0 }, cursor);
    assert.ok(Math.abs((s.zoomTarget ?? 0) - 2.4428) < 1e-4);
    for (let i = 0; i < 200 && stepZoom(s, 16); i++);
    assert.equal(s.zoomTarget, null);
    const after = worldToScreen(s.transform, worldBefore);
    assert.ok(Math.abs(after.x - cursor.x) < 1e-6 && Math.abs(after.y - cursor.y) < 1e-6);
    assert.ok(Math.abs(s.transform.k - 2.4428) < 1e-3);
  });

  test("line and page wheel modes scale the delta; the target clamps to the limits", () => {
    const { s } = camera();
    applyWheel(s, { deltaY: -1, deltaMode: 1 }, { x: 0, y: 0 });
    assert.ok(Math.abs((s.zoomTarget ?? 0) - 1.0513) < 1e-4);
    for (let i = 0; i < 6; i++) applyWheel(s, { deltaY: -3, deltaMode: 2 }, { x: 0, y: 0 });
    assert.equal(s.zoomTarget, 40);
  });

  test("a user wheel clears autoFit and any flight", () => {
    const { s } = camera();
    s.autoFit = true;
    s.flight = { k: 1, x: 0, y: 0 };
    applyWheel(s, { deltaY: 10, deltaMode: 0 }, { x: 0, y: 0 });
    assert.equal(s.autoFit, false);
    assert.equal(s.flight, null);
  });

  test("one step eases by 1 - e^(-dt/45), with dt clamped to [8, 100] ms", () => {
    const { s } = camera();
    s.zoomTarget = 2;
    s.zoomAnchor = { x: 0, y: 0 };
    stepZoom(s, 45);
    assert.ok(Math.abs(s.transform.k - 1.632) < 1e-3);
    const slow = camera();
    slow.s.zoomTarget = 2;
    slow.s.zoomAnchor = { x: 0, y: 0 };
    stepZoom(slow.s, 5000);
    assert.ok(Math.abs(slow.s.transform.k - 1.8916) < 1e-3);
  });
});

describe("flight and user input", () => {
  test("a flight glides toward its destination and snaps onto it when close", () => {
    const { s } = camera();
    s.flight = { k: 2, x: 100, y: 50 };
    assert.equal(stepZoom(s, 60), true);
    assert.ok(s.transform.k > 1 && s.transform.k < 2, `mid-glide k=${s.transform.k}`);
    for (let i = 0; i < 200 && stepZoom(s, 16); i++);
    assert.deepEqual(s.transform, { k: 2, x: 100, y: 50 });
    assert.equal(s.flight, null);
  });

  test("user camera input cancels a flight and a wheel ease and clears autoFit", () => {
    const { s } = camera();
    s.flight = { k: 2, x: 0, y: 0 };
    s.zoomTarget = 3;
    s.zoomAnchor = { x: 1, y: 1 };
    s.autoFit = true;
    userCamera(s);
    assert.equal(s.flight, null);
    assert.equal(s.zoomTarget, null);
    assert.equal(s.autoFit, false);
    assert.equal(stepZoom(s, 16), false);
  });

  test("a wheel event with a non-finite delta changes nothing", () => {
    const { s } = camera();
    applyWheel(s, { deltaY: Number.NaN, deltaMode: 0 }, { x: 0, y: 0 });
    assert.equal(s.zoomTarget, null);
  });
});

describe("pinch", () => {
  test("zooms by the distance ratio about the midpoint while panning with it", () => {
    const { s } = camera();
    setTransform(s, { k: 1, x: 0, y: 0 });
    pinch(s, { mid: { x: 200, y: 100 }, dist: 100 }, { mid: { x: 230, y: 100 }, dist: 200 });
    assert.equal(s.transform.k, 2);
    assert.deepEqual(worldToScreen(s.transform, { x: 200, y: 100 }), { x: 230, y: 100 });
  });
});

describe("resize", () => {
  test("keeps the previous centre's world point at the new centre once fitted", () => {
    const { s } = camera(500, 300);
    fit(s, BOX);
    setTransform(s, { k: 3, x: 40, y: 10 });
    const centreWorld = { x: (250 - 40) / 3, y: (150 - 10) / 3 };
    resize(s, 800, 600, BOX);
    const c = worldToScreen(s.transform, centreWorld);
    assert.ok(Math.abs(c.x - 400) < 1e-9 && Math.abs(c.y - 300) < 1e-9);
    assert.equal(s.transform.k, 3);
  });

  test("fits instead when not yet fitted, or while autoFit is on, and refreshes kFit", () => {
    const first = camera(0, 0);
    resize(first.s, 500, 300, BOX);
    assert.deepEqual(first.s.transform, { k: 4.2, x: 250, y: 150 });
    const embedded = camera(500, 300);
    fit(embedded.s, BOX);
    embedded.s.autoFit = true;
    resize(embedded.s, 1000, 300, BOX);
    assert.equal(embedded.s.transform.k, 4.4);
    assert.equal(embedded.s.kFit, 4.4);
  });
});

describe("backing store", () => {
  test("is round(css * dpr), at least 1", () => {
    assert.equal(backingSize(333, 1.5), 500);
    assert.equal(backingSize(0, 2), 1);
  });

  test("dpr is capped at 2 on coarse pointers only", () => {
    assert.equal(effectiveDpr(3, true), 2);
    assert.equal(effectiveDpr(3, false), 3);
    assert.equal(effectiveDpr(1.5, true), 1.5);
    assert.equal(effectiveDpr(0, false), 1);
  });
});

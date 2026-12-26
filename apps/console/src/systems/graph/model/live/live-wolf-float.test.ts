import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  balancePoint,
  featureSaveId,
  floatStep,
  keepApart,
  keepClear,
  layoutCentre,
  newFloatBody,
  pullWeight,
  releaseDrag,
  restPoint,
  wolfSaveId,
} from "./live-wolf-float.ts";

describe("wolf float: where the pulls balance", () => {
  it("sits at the weighted middle of the pulls, nearer the heavier one", () => {
    const p = balancePoint(
      [
        { x: 0, y: 0, w: 1 },
        { x: 100, y: 0, w: 3 },
      ],
      { x: 9, y: 9 },
    );
    assert.deepEqual(p, { x: 75, y: 0 });
  });
  it("with no pull (or no weight) stays at the fallback", () => {
    assert.deepEqual(balancePoint([], { x: 4, y: 5 }), { x: 4, y: 5 });
    assert.deepEqual(balancePoint([{ x: 50, y: 50, w: 0 }], { x: 4, y: 5 }), { x: 4, y: 5 });
  });
  it("a recent connection pulls with its full weight, fades linearly to nothing over the trail time", () => {
    assert.equal(pullWeight(2, 0, 10), 2);
    assert.equal(pullWeight(2, 5, 10), 1);
    assert.equal(pullWeight(2, 10, 10), 0);
    assert.equal(pullWeight(2, 99, 10), 0);
  });
});

describe("wolf float: the damped glide", () => {
  it("glides to the goal without overshooting or jittering", () => {
    const b = newFloatBody(0, 0);
    let prev = 0;
    for (let i = 0; i < 600; i++) {
      floatStep(b, { x: 100, y: 0 }, 1 / 60, 1.2, false);
      assert.ok(b.x >= prev - 1e-9, "never moves back");
      assert.ok(b.x <= 100.01, "no overshoot");
      prev = b.x;
    }
    assert.ok(Math.abs(b.x - 100) < 0.5 && Math.abs(b.vx) < 0.5, `settled (${b.x})`);
  });
  it("snaps to the goal under reduced motion", () => {
    const b = newFloatBody(0, 0);
    floatStep(b, { x: 40, y: -8 }, 1 / 60, 1.2, true);
    assert.deepEqual([b.x, b.y], [40, -8]);
  });
});

describe("wolf float: spacing", () => {
  it("keeps a point at least the minimum distance from the den, along the way it lies", () => {
    assert.deepEqual(keepClear({ x: 10, y: 0 }, { x: 0, y: 0 }, 50), { x: 50, y: 0 });
    assert.deepEqual(keepClear({ x: 80, y: 0 }, { x: 0, y: 0 }, 50), { x: 80, y: 0 });
  });
  it("pushes two wolves that are too close apart, evenly, and leaves far ones alone", () => {
    const pts = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 500, y: 0 },
    ];
    keepApart(pts, 30);
    assert.deepEqual([pts[0]!.x, pts[1]!.x, pts[2]!.x], [-10, 20, 500]);
  });
});

describe("wolf float: drag and saved ids", () => {
  it("names wolves home:<wolf> and feature wolves feature:<workId>", () => {
    assert.equal(wolfSaveId("alpha"), "home:alpha");
    assert.equal(featureSaveId("work-wolfpack-tsASHFR"), "feature:work-wolfpack-tsASHFR");
  });
  it("a grabbed wolf stays where the pointer holds it; on release it floats on from the drop point", () => {
    const b = newFloatBody(0, 0);
    b.pinned = true;
    b.x = 300;
    b.y = 40;
    floatStep(b, { x: 0, y: 0 }, 0.5, 1.2, false);
    assert.deepEqual([b.x, b.y], [300, 40]);
    releaseDrag(b);
    floatStep(b, { x: 0, y: 0 }, 1 / 60, 1.2, false);
    assert.ok(b.x < 300 && b.x > 290, `starts gliding from the drop (${b.x})`);
  });
});

describe("with Home off nothing anchors to the hidden home", () => {
  it("with Home off a pull-less wolf rests at its last ring slot, never drifting with its current spot", () => {
    assert.deepEqual(restPoint(false, { x: 100, y: 0 }, { x: 7, y: 9 }), { x: 7, y: 9 });
    assert.ok(Number.isFinite(restPoint(false, { x: 100, y: 0 }, { x: 100, y: 0 }).x));
    assert.deepEqual(restPoint(true, { x: 100, y: 0 }, { x: 7, y: 9 }), { x: 100, y: 0 });
  });

  it("a stale den pin does not move the layout centre while Home is off", () => {
    assert.deepEqual(layoutCentre(false, { x: 500, y: 500 }, { x: 1, y: 2 }), { x: 1, y: 2 });
    assert.deepEqual(layoutCentre(true, { x: 500, y: 500 }, { x: 1, y: 2 }), { x: 500, y: 500 });
  });
});

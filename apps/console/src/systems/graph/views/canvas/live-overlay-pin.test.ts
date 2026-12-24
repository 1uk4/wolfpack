/** The Den (the home icon) dropped by the owner stays where it was dropped, also after a reload, until released; wolves are not pinnable. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { LIVE_DEFAULTS, LiveOverlay, type OverlayHost } from "./live-overlay.ts";

(globalThis as { Path2D?: unknown }).Path2D ??= class {};

type Batch = Record<string, { x: number; y: number }>;
const host: OverlayHost = {
  nodePos: () => null,
  hasNode: () => false,
  nodeColor: () => undefined,
  center: () => ({ x: 0, y: 0 }),
  extentRadius: () => 1000,
  colors: { node: "#888888", edge: "#444444", label: "#cccccc", hoverText: "#ffffff" },
  fontFamily: "sans-serif",
};
const TR = { x: 0, y: 0, k: 1 };

function rig(saved?: Batch) {
  const o = new LiveOverlay(() => {});
  const batches: Batch[] = [];
  o.onPersist = (b) => batches.push(b);
  if (saved) o.setSavedPositions(new Map(Object.entries(saved)));
  let wall = 1_800_000_000_000;
  let t = 1000;
  o.dispatch({ type: "roster", wolves: ["alpha"], now: wall });
  const frames = (n: number) => {
    for (let i = 0; i < n; i++) {
      wall += 16;
      t += 16;
      o.step(t, 0.016, host, 0.5);
    }
  };
  const wolf = () => o.items(host, 0.5, wall).find((it) => it.kind === "wolf")!;
  const fromDen = (x: number, y: number) => Math.hypot(wolf().x - x, wolf().y - y);
  return { o, batches, frames, wolf, fromDen };
}
const withClock = <T>(fn: () => T): T => {
  const real = Date.now;
  let wall = 1_800_000_000_000;
  Date.now = () => (wall += 16);
  try {
    return fn();
  } finally {
    Date.now = real;
  }
};

test("a dropped den stays where it was dropped and the wolves rest round it there", () =>
  withClock(() => {
    const { o, frames, fromDen } = rig();
    frames(600);
    assert.ok(fromDen(0, 0) < 400, "wolf rests round the computed centre");
    assert.equal(o.denHitTest(0, 0, TR, 4), true);
    o.dragDenTo(3000, 2000);
    o.dropDen();
    frames(900);
    assert.equal(o.denHitTest(3000, 2000, TR, 4), true);
    assert.equal(o.denHitTest(0, 0, TR, 4), false);
    assert.ok(fromDen(3000, 2000) < 400, "wolf followed the den");
  }));

test("the den pin is saved and a reloaded overlay starts with the den there", () =>
  withClock(() => {
    const a = rig();
    a.frames(5);
    a.o.dragDenTo(3000, 2000);
    a.o.dropDen();
    const saved = Object.assign({}, ...a.batches) as Batch;
    assert.deepEqual(saved["homeden:den"], { x: 3000, y: 2000 });
    assert.deepEqual(saved["homedenpin:den"], { x: 1, y: 0 });
    const b = rig(saved);
    assert.equal(b.o.denHitTest(3000, 2000, TR, 4), true);
  }));

test("releasing a pinned den returns it to its computed centre and saves the release", () =>
  withClock(() => {
    const { o, batches, frames } = rig();
    frames(5);
    o.dragDenTo(3000, 2000);
    o.dropDen();
    assert.equal(o.unpinDen(), true);
    assert.equal(o.unpinDen(), false);
    assert.equal(o.denHitTest(0, 0, TR, 4), true);
    assert.deepEqual(Object.assign({}, ...batches)["homedenpin:den"], { x: 0, y: 0 });
  }));

test("a dropped wolf is not pinned: it floats on from the drop point", () =>
  withClock(() => {
    const { o, batches, frames, wolf } = rig();
    frames(5);
    assert.equal(o.grab(wolf()), true);
    o.dragTo(2500, 2400);
    o.drop();
    frames(600);
    assert.ok(Math.hypot(wolf().x - 2500, wolf().y - 2400) > 50, "floated away from the drop point");
    assert.equal(
      Object.keys(Object.assign({}, ...batches)).some((id) => id.startsWith("homepin")),
      false,
    );
  }));

test("with Home off the den is not hittable, drags and saves no pin, and a pull-less wolf holds its place", () =>
  withClock(() => {
    const { o, batches, frames, wolf } = rig();
    frames(600);
    o.configure({ ...LIVE_DEFAULTS, home: false });
    frames(5);
    const at = { x: wolf().x, y: wolf().y };
    assert.equal(o.denHitTest(0, 0, TR, 4), false);
    o.dragDenTo(3000, 2000);
    o.dropDen();
    assert.equal(o.denPinned(), null);
    frames(900);
    assert.ok(Math.hypot(wolf().x - at.x, wolf().y - at.y) < 5, "no home pull or keep-clear moves it");
    assert.equal(Object.keys(Object.assign({}, ...batches)).includes("homeden:den"), false);
  }));

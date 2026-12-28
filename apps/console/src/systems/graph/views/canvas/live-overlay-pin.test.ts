/** Wolves float free round the layout centre and are not pinnable; old saved ids from the removed den pin load and are ignored. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { LiveOverlay, type OverlayHost } from "./live-overlay.ts";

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

function rig(saved?: Batch, on: OverlayHost = host) {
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
      o.step(t, 0.016, on, 0.5);
    }
  };
  const wolf = () => o.items(on, 0.5, wall).find((it) => it.kind === "wolf")!;
  return { o, batches, frames, wolf };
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

test("on a fresh page a wolf rests near the layout centre and holds its place", () =>
  withClock(() => {
    const { frames, wolf } = rig();
    frames(600);
    const at = { x: wolf().x, y: wolf().y };
    assert.ok(Math.hypot(at.x, at.y) < 100, `near the centre (${at.x},${at.y})`);
    frames(900);
    assert.ok(Math.hypot(wolf().x - at.x, wolf().y - at.y) < 5, "nothing moves it");
  }));

test("a saved den pin from before is ignored and never written back", () =>
  withClock(() => {
    const { batches, frames, wolf } = rig({ "homeden:den": { x: 3000, y: 2000 }, "homedenpin:den": { x: 1, y: 0 } });
    frames(1200);
    assert.ok(Math.hypot(wolf().x, wolf().y) < 100, "the wolf did not follow the old pin");
    assert.deepEqual(
      Object.keys(Object.assign({}, ...batches)).filter((id) => id.startsWith("homeden")),
      [],
    );
  }));

/** A wolf on a layout whose centre (and node extent) the test moves about. */
function moving() {
  const layout = { x: 0, y: 0, extent: 1000 as number | null };
  const r = rig(undefined, { ...host, center: () => ({ x: layout.x, y: layout.y }), extentRadius: () => layout.extent });
  const away = (x: number, y: number) => Math.hypot(r.wolf().x - x, r.wolf().y - y);
  return { ...r, layout, away };
}

test("a wolf rests round the nodes that arrive after a placeholder centre", () =>
  withClock(() => {
    const { frames, layout, away } = moving();
    layout.extent = null;
    frames(100);
    Object.assign(layout, { x: 3000, y: 2000, extent: 1000 });
    frames(900);
    assert.ok(away(3000, 2000) < 100);
  }));

test("a wolf glides after a layout centre that moves a long way", () =>
  withClock(() => {
    const { frames, layout, away } = moving();
    frames(600);
    Object.assign(layout, { x: 3000, y: 2000 });
    frames(1);
    assert.ok(away(0, 0) < 100, "no jump");
    frames(900);
    assert.ok(away(3000, 2000) < 100);
  }));

test("a resting wolf does not follow a small move of the layout centre", () =>
  withClock(() => {
    const { frames, wolf, layout, away } = moving();
    frames(600);
    const at = { x: wolf().x, y: wolf().y };
    layout.x = 300;
    frames(900);
    assert.ok(away(at.x, at.y) < 5);
  }));

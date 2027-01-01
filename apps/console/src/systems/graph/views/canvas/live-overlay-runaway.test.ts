/** A wolf body never stays non-finite or flies off the map: the layout centre (the node bbox) can be NaN or far away for a frame while the sim rebuilds. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { LiveOverlay, type OverlayHost } from "./live-overlay.ts";

(globalThis as { Path2D?: unknown }).Path2D ??= class {};

function run(centreAt: (i: number) => { x: number; y: number }, frames: number) {
  let i = 0;
  const host: OverlayHost = {
    nodePos: () => null,
    hasNode: () => false,
    nodeColor: () => undefined,
    center: () => centreAt(i),
    extentRadius: () => 1000,
    colors: { node: "#888888", edge: "#444444", label: "#cccccc", hoverText: "#ffffff" },
    fontFamily: "sans-serif",
  };
  const o = new LiveOverlay(() => {});
  const saved: Array<Record<string, { x: number; y: number }>> = [];
  o.onPersist = (b) => saved.push(b);
  const real = Date.now;
  let wall = 1_800_000_000_000;
  Date.now = () => wall;
  try {
    o.dispatch({ type: "roster", wolves: ["alpha"], now: wall });
    for (i = 0; i < frames; i++) {
      wall += 16;
      o.step(1000 + i * 16, 0.016, host, 0.5);
    }
    const w = o.items(host, 0.5, wall).find((it) => it.kind === "wolf")!;
    return { w, saved };
  } finally {
    Date.now = real;
  }
}

test("a layout centre that is NaN for two frames does not leave a wolf NaN for good", () => {
  const { w } = run((i) => (i >= 300 && i < 302 ? { x: Number.NaN, y: Number.NaN } : { x: 0, y: 0 }), 600);
  assert.ok(Number.isFinite(w.x) && Number.isFinite(w.y), `wolf at ${w.x},${w.y}`);
});

test("a layout centre that jumps a million units away for a few seconds never gets a wolf saved out there", () => {
  const { saved } = run((i) => (i >= 700 && i < 1300 ? { x: -667450, y: 858122 } : { x: 0, y: 0 }), 1500);
  for (const b of saved) for (const p of Object.values(b)) assert.ok(Math.abs(p.x) <= 1e5 && Math.abs(p.y) <= 1e5, `saved ${p.x},${p.y}`);
});

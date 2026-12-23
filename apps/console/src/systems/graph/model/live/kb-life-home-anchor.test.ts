import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { emptyKbLife } from "./kb-life.ts";
import { drawKbLife } from "../../views/canvas/kb-life-draw.ts";
import { LIVE_TUNING } from "./live-tuning.ts";

const host = {
  nodePos: () => null,
  hasNode: () => false,
  nodeColor: () => undefined,
  center: () => ({ x: 0, y: 0 }), // the layout's bbox centre: where Home was before the owner dragged it
  colors: { node: "#999", label: "#fff", hoverText: "#fff" },
  fontFamily: "sans-serif",
};

describe("memory dots follow a dragged Home", () => {
  it("rings the topic dots round the pinned Home point, not the layout centre", () => {
    const kb = {
      ...emptyKbLife(0, true),
      wolves: { w: { count: 1, capacity: 10, fill: 0.1, prevFill: 0.1, changedAt: 0 } },
      topics: [{ id: "t", wolf: "w", born: 0, slot: 0 }],
    };
    const dots: { x: number; y: number }[] = [];
    const ctx = new Proxy(
      {
        canvas: { width: 100, height: 100 },
        getTransform: () => {
          throw new Error("none");
        },
        arc: (x: number, y: number) => dots.push({ x, y }),
      },
      {
        get: (t, p) => (p in t ? (t as never)[p] : () => ({ addColorStop() {} })),
        set: () => true,
      },
    ) as unknown as CanvasRenderingContext2D;
    const home = { x: 5000, y: -3000 };
    drawKbLife(ctx, kb, host, () => ({ x: 5000, y: -3000, r: 10, color: "#0f0", alpha: 1 }), 1, 0, true, null, 1, undefined, home);
    const dot = dots[dots.length - 1]!; // the topic dot is the last arc
    assert.ok(Math.abs(Math.hypot(dot.x - home.x, dot.y - home.y) - LIVE_TUNING.kbRingPx) < 1e-6, `dot at ${dot.x},${dot.y}`);
  });
});

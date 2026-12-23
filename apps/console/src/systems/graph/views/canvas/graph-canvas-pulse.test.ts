import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { GraphCanvasRenderer } from "./graph-canvas.ts";
import { DEFAULT_RENDER_SETTINGS } from "../../model/settings/schema.ts";

function fakeCanvas(): HTMLCanvasElement {
  const ctx = new Proxy({}, { get: () => () => ({ addColorStop() {} }), set: () => true });
  return {
    getContext: () => ctx,
    addEventListener() {},
    removeEventListener() {},
    style: { cursor: "" },
    clientWidth: 400,
    clientHeight: 300,
    width: 400,
    height: 300,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 300 }),
  } as unknown as HTMLCanvasElement;
}

describe("activity pulse with Motion off", () => {
  const g = globalThis as unknown as Record<string, unknown>;
  let queue: (() => void)[] = [];
  let reduced = true;
  beforeEach(() => {
    queue = [];
    reduced = true;
    g.requestAnimationFrame = (cb: () => void) => queue.push(cb);
    g.cancelAnimationFrame = () => {};
    g.Path2D = class {
      moveTo() {}
      arc() {}
      lineTo() {}
    };
    g.window = { devicePixelRatio: 1, matchMedia: () => ({ matches: true }), addEventListener() {} }; // the OS asks for reduced motion in every test: only the Motion setting counts
    g.ResizeObserver = class {
      observe() {}
      disconnect() {}
    };
  });
  afterEach(() => {
    for (const k of ["requestAnimationFrame", "cancelAnimationFrame", "Path2D", "window", "ResizeObserver"]) delete g[k];
  });

  const load = (r: GraphCanvasRenderer): void => {
    const base = DEFAULT_RENDER_SETTINGS;
    r.setSettings({ ...base, live: { ...base.live, motion: reduced ? "off" : "on" } });
    r.setData({ nodes: [{ id: "a", label: "A", x: 0, y: 0 }], edges: [] } as never);
  };

  it("draws a static halo for the short fixed time and keeps no frame loop running", () => {
    const r = new GraphCanvasRenderer(fakeCanvas(), { onCameraMove() {}, onCommit() {} } as never);
    load(r);
    queue.splice(0).forEach((f) => f());
    assert.equal(r.pulse(["a"]), 1);
    queue.splice(0).forEach((f) => f()); // the one frame that draws the halo
    assert.equal(queue.length, 0); // nothing animates, so nothing is rescheduled
    r.destroy();
  });

  it("with Motion on the pulse keeps animating even though the OS asks for reduced motion", () => {
    reduced = false;
    const r = new GraphCanvasRenderer(fakeCanvas(), { onCameraMove() {}, onCommit() {} } as never);
    load(r);
    queue.splice(0).forEach((f) => f());
    r.pulse(["a"]);
    queue.splice(0).forEach((f) => f());
    assert.equal(queue.length, 1);
    r.destroy();
  });
});

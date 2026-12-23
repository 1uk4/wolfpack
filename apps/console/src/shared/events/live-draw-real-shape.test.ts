/** The real /v1/graph pack payload (3 wolves, hub, 2 machines, 4 workspaces) reaches the overlay, which then draws Home and every wolf. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createEventHub } from "./hub.ts";
import { packWolves } from "../../systems/graph/api/adapter.ts";
import { attachLiveOverlay, type OverlayHost as AttachHost } from "../../systems/graph/views/live-attach.ts";
import type { LiveOverlay, OverlayHost } from "../../systems/graph/views/canvas/live-overlay.ts";
import { DEFAULT_RENDER_SETTINGS } from "../../systems/graph/model/render-settings.ts";

const pack = {
  v: 1,
  pack: "default",
  at: 1,
  nodes: [
    { id: "hub", kind: "hub", label: "hub" },
    { id: "mach:mac", kind: "machine", label: "mac" },
    { id: "mach:host-a", kind: "machine", label: "host-a" },
    { id: "wolf:alpha", kind: "wolf", label: "alpha" },
    { id: "wolf:beta", kind: "wolf", label: "beta" },
    { id: "wolf:gamma", kind: "wolf", label: "gamma" },
    { id: "ws:personal", kind: "workspace", label: "personal" },
  ],
  edges: [
    { from: "hub", to: "mach:mac", kind: "hosts" },
    { from: "mach:mac", to: "wolf:alpha", kind: "hosts" },
    { from: "mach:mac", to: "wolf:gamma", kind: "hosts" },
    { from: "mach:host-a", to: "wolf:beta", kind: "hosts" },
  ],
} as never;

function recordingCtx() {
  const calls: Array<{ fn: string; args: unknown[] }> = [];
  const ctx = new Proxy(
    {},
    {
      get: (_t, p: string) =>
        p === "measureText"
          ? () => ({ width: 10 })
          : p === "createRadialGradient" || p === "createLinearGradient"
            ? () => ({ addColorStop() {} })
            : (...args: unknown[]) => {
                calls.push({ fn: p, args });
              },
      set: () => true,
    },
  ) as unknown as CanvasRenderingContext2D;
  return { ctx, calls };
}

(globalThis as { Path2D?: unknown }).Path2D ??= class {};

test("the real pack graph gives the overlay Home and three wolves with finite positions, and the draw paints them", () => {
  let overlay: LiveOverlay | null = null;
  const renderer: AttachHost = {
    setOverlay: (o) => {
      overlay = o;
    },
    setSavedWolves: () => {},
    requestRedraw: () => {},
  };
  const att = attachLiveOverlay({
    renderer,
    hub: createEventHub({ open: () => ({ async *[Symbol.asyncIterator]() {} }) } as never),
    settings: DEFAULT_RENDER_SETTINGS,
    privateView: false,
    wolves: packWolves(pack),
    threads: [],
    stored: {},
    persist: () => {},
  });
  const o = overlay as unknown as LiveOverlay;
  try {
    const host: OverlayHost = {
      nodePos: () => null,
      hasNode: () => false,
      nodeColor: () => undefined,
      center: () => ({ x: 500, y: 400 }),
      extentRadius: () => 1000,
      colors: { node: "#888888", edge: "#444444", label: "#cccccc", hoverText: "#ffffff" },
      fontFamily: "sans-serif",
    };
    for (let i = 0; i < 5; i++) o.step(1000 + i * 16, 0.016, host, 0.5);
    const wolves = o.items(host, 0.5, Date.now()).filter((i) => i.kind === "wolf");
    assert.deepEqual(wolves.map((w) => w.wolf).sort(), ["alpha", "beta", "gamma"]);
    for (const w of wolves) {
      assert.ok(Number.isFinite(w.x) && Number.isFinite(w.y) && w.r > 0);
    }
    const { ctx, calls } = recordingCtx();
    o.draw(ctx, host, 0.5, 2000);
    const arcsAtHome = calls.filter((c) => (c.fn === "arc" || c.fn === "ellipse") && c.args[0] === 500 && c.args[1] === 400);
    assert.ok(arcsAtHome.length > 0, "Home disc drawn at the centre");
    assert.ok(
      calls.some((c) => c.fn === "stroke" && c.args[0] !== undefined),
      "Home icon path stroked",
    );
    assert.ok(calls.filter((c) => c.fn === "fill" || c.fn === "drawImage").length >= 3, "wolf bodies painted");
  } finally {
    att.stop();
  }
});

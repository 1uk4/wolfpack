/** A real-shaped old-hub consolidate then promote, through live-attach, makes a memory orb fly from the wolf. */
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { attachLiveOverlay, type OverlayHost as AttachHost } from "./live-attach.ts";
import type { LiveOverlay, OverlayHost } from "./canvas/live-overlay.ts";
import { DEFAULT_RENDER_SETTINGS } from "../model/render-settings.ts";

(globalThis as { Path2D?: unknown }).Path2D ??= class {};

const frame = (verb: string, extra: object) => ({
  type: "pack.activity",
  at: "2026-12-07T17:51:25.167Z",
  event: { v: 1, id: `id-${verb}`, pack: "default", ts: Date.now(), ttlMs: 90000, actor: { kind: "wolf", wolf: "alpha" }, verb, domain: "wolfpack", ...extra },
});

test("a consolidate then a promote in the old hub's shape fly an orb out of the wolf's orbit", () => {
  let overlay: LiveOverlay | null = null;
  let push: (e: unknown) => void = () => {};
  const hub = {
    subscribe: (t: string, cb: (e: unknown) => void) => {
      if (t === "pack.activity") push = cb;
      return () => {};
    },
  };
  const renderer: AttachHost = {
    setOverlay: (o) => {
      overlay = o;
    },
    setSavedWolves: () => {},
    requestRedraw: () => {},
  };
  const att = attachLiveOverlay({
    renderer,
    hub: hub as never,
    settings: DEFAULT_RENDER_SETTINGS,
    privateView: false,
    wolves: [{ name: "alpha" } as never],
    threads: [],
    stored: {},
    persist: () => {},
  });
  const o = overlay as unknown as LiveOverlay;
  try {
    const host: OverlayHost = {
      nodePos: (id) => (id === "dom:wolfpack" ? { x: 900, y: 100 } : null),
      hasNode: (id) => id === "dom:wolfpack",
      nodeColor: () => undefined,
      center: () => ({ x: 500, y: 400 }),
      extentRadius: () => 1000,
      colors: { node: "#888888", edge: "#444444", label: "#cccccc", hoverText: "#ffffff" },
      fontFamily: "sans-serif",
    };
    push(frame("memory-consolidate", { detail: { count: 7, topicIds: ["t1"] } }));
    push(frame("memory-promote", { target: { kind: "domain", id: "wolfpack" }, detail: { ref: "c-1", topicIds: ["t1"] } }));
    const t = 0;
    for (let i = 0; i < 5; i++) o.step(t + i * 16, 0.016, host, 0.5);
    const paint = (at: number) => {
      const arcs: number[][] = [];
      const ctx = new Proxy(
        {},
        {
          get: (_t, p: string) =>
            p === "arc"
              ? (...a: number[]) => {
                  arcs.push(a);
                }
              : p === "measureText"
                ? () => ({ width: 10 })
                : p === "createRadialGradient" || p === "createLinearGradient"
                  ? () => ({ addColorStop() {} })
                  : () => {},
          set: () => true,
        },
      ) as unknown as CanvasRenderingContext2D;
      o.step(at, 0.016, host, 0.5);
      o.draw(ctx, host, 0.5, at);
      return arcs;
    };
    // in the air: an orb of orb size is painted away from the layout centre
    assert.ok(
      paint(t).some(([x, y, r]) => Math.hypot(x! - 500, y! - 400) > 20 && r! < 10 && r! > 2),
      "orb in flight away from the layout centre",
    );
    // the curator files it: the orb travels on to the domain node
    push(
      frame("curate-done", {
        actor: { kind: "hub", title: "curator" },
        target: { kind: "kb-entry", id: "kb-x", domain: "wolfpack" },
        detail: { ref: "t1", topicIds: ["t1"], outcome: "create" },
      }),
    );
    const realNow = Date.now;
    Date.now = () => realNow() + 5000;
    paint(0);
    Date.now = () => realNow() + 5000 + 2900;
    const late = paint(0);
    Date.now = realNow;
    assert.ok(
      late.some(([x, y]) => Math.hypot(x! - 900, y! - 100) < 40),
      "orb arrives at the domain node",
    );
  } finally {
    att.stop();
  }
});

test("a real consolidation (5 work-record promotes then a consolidate, no curate-done) flies orbs to the work node, leaves none waiting, and keeps the topic dots", () => {
  const frames = JSON.parse(readFileSync(new URL("../__fixtures__/consolidation-frames.json", import.meta.url), "utf8")) as unknown[];
  let overlay: LiveOverlay | null = null;
  let push: (e: unknown) => void = () => {};
  const hub = {
    subscribe: (t: string, cb: (e: unknown) => void) => {
      if (t === "pack.activity") push = cb;
      return () => {};
    },
  };
  const renderer: AttachHost = {
    setOverlay: (o) => {
      overlay = o;
    },
    setSavedWolves: () => {},
    requestRedraw: () => {},
  };
  const att = attachLiveOverlay({
    renderer,
    hub: hub as never,
    settings: DEFAULT_RENDER_SETTINGS,
    privateView: false,
    wolves: [{ name: "alpha" } as never],
    threads: [],
    stored: {},
    persist: () => {},
  });
  const o = overlay as unknown as LiveOverlay;
  const realNow = Date.now;
  try {
    const host: OverlayHost = {
      nodePos: (id) => (id === "work:Zq00001" ? { x: 900, y: 100 } : null),
      hasNode: (id) => id === "work:Zq00001",
      nodeColor: () => undefined,
      center: () => ({ x: 500, y: 400 }),
      extentRadius: () => 1000,
      colors: { node: "#888888", edge: "#444444", label: "#cccccc", hoverText: "#ffffff" },
      fontFamily: "sans-serif",
    };
    const base = realNow();
    const paint = (ms: number) => {
      Date.now = () => base + ms;
      const arcs: number[][] = [];
      const ctx = new Proxy(
        {},
        {
          get: (_t, p: string) =>
            p === "arc"
              ? (...a: number[]) => {
                  arcs.push(a);
                }
              : p === "measureText"
                ? () => ({ width: 10 })
                : p === "createRadialGradient" || p === "createLinearGradient"
                  ? () => ({ addColorStop() {} })
                  : () => {},
          set: () => true,
        },
      ) as unknown as CanvasRenderingContext2D;
      o.step(ms, 0.016, host, 0.5);
      o.draw(ctx, host, 0.5, ms);
      return arcs;
    };
    Date.now = () => base;
    for (const f of frames) push(f);
    const orbAt = (arcs: number[][], x: number, y: number, d: number) => arcs.some(([ax, ay, r]) => r! > 2 && r! < 10 && Math.hypot(ax! - x, ay! - y) < d);
    for (let ms = 0; ms < 3000; ms += 100) paint(ms); // the frame loop: one queued flight starts per step, 900 ms apart
    const mid = paint(3000);
    assert.ok(orbAt(mid, 900, 100, 450) && !orbAt(mid, 900, 100, 5), "mid-flight: between the wolf and the work node");
    assert.ok(orbAt(paint(5600), 900, 100, 5), "an orb reaches the work node");
    const kb = () => (o as unknown as { kb: { flights: unknown[]; topics: unknown[] } }).kb;
    for (let ms = 5700; ms <= 20000; ms += 100) paint(ms);
    assert.equal(kb().flights.length, 0, "no work flight waits for a curate-done");
    assert.equal(kb().topics.length, 2, "the consolidate leaves its two topic dots beside the wolf");
  } finally {
    Date.now = realNow;
    att.stop();
  }
});

test("a den-topic promote waiting for the curator flies on to the entry when the hub's decision for the topic (or a split part) appears", async () => {
  let overlay: LiveOverlay | null = null;
  let push: (e: unknown) => void = () => {};
  const hub = {
    subscribe: (t: string, cb: (e: unknown) => void) => {
      if (t === "pack.activity") push = cb;
      return () => {};
    },
  };
  const renderer: AttachHost = {
    setOverlay: (o) => {
      overlay = o;
    },
    setSavedWolves: () => {},
    requestRedraw: () => {},
  };
  const realNow = Date.now;
  const base = realNow();
  Date.now = () => base;
  const asked: string[] = [];
  const decisions = async (domain: string) => {
    asked.push(domain);
    return [{ from: "alpha", denTopicId: "t1~a", outcome: "create", entryId: "kb-x", title: "X", at: new Date(base + 1000).toISOString() }] as never;
  };
  const att = attachLiveOverlay({
    renderer,
    hub: hub as never,
    settings: DEFAULT_RENDER_SETTINGS,
    privateView: false,
    wolves: [{ name: "alpha" } as never],
    threads: [],
    stored: {},
    persist: () => {},
    decisions,
  });
  const o = overlay as unknown as LiveOverlay;
  try {
    const host: OverlayHost = {
      nodePos: (id) => (id === "ent:kb-x" ? { x: 900, y: 100 } : null),
      hasNode: (id) => id === "ent:kb-x",
      nodeColor: () => undefined,
      center: () => ({ x: 500, y: 400 }),
      extentRadius: () => 1000,
      colors: { node: "#888888", edge: "#444444", label: "#cccccc", hoverText: "#ffffff" },
      fontFamily: "sans-serif",
    };
    const paint = (ms: number) => {
      Date.now = () => base + ms;
      const arcs: number[][] = [];
      const ctx = new Proxy(
        {},
        {
          get: (_t, p: string) =>
            p === "arc"
              ? (...a: number[]) => {
                  arcs.push(a);
                }
              : p === "measureText"
                ? () => ({ width: 10 })
                : p === "createRadialGradient" || p === "createLinearGradient"
                  ? () => ({ addColorStop() {} })
                  : () => {},
          set: () => true,
        },
      ) as unknown as CanvasRenderingContext2D;
      o.step(ms, 0.016, host, 0.5);
      o.draw(ctx, host, 0.5, ms);
      return arcs;
    };
    push(frame("memory-promote", { target: { kind: "domain", id: "wolfpack" }, detail: { ref: "c-1", topicIds: ["t1"] } }));
    for (let ms = 0; ms < 6000; ms += 100) paint(ms); // flies to the curator and waits
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(asked.slice(0, 1), ["wolfpack"]);
    const near = (arcs: number[][]) => arcs.some(([x, y, r]) => r! > 2 && r! < 10 && Math.hypot(x! - 900, y! - 100) < 5);
    let seen = false;
    for (let ms = 6000; ms < 17000; ms += 100) seen = near(paint(ms)) || seen;
    assert.ok(seen, "the orb reaches the entry node");
  } finally {
    Date.now = realNow;
    att.stop();
  }
});

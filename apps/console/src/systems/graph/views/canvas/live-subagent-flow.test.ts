import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseActivityEvent } from "@wolfpack/protocol";
import { LiveOverlay, type OverlayHost } from "./live-overlay.ts";

const FEATURE = "alpha/feature-work-wolfpack-8LYFQ2L";
const nodes: Record<string, { x: number; y: number }> = {
  "work:AAAAAAA": { x: 800, y: 0 },
  "work:BBBBBBB": { x: 0, y: 800 },
  "work:8LYFQ2L": { x: 800, y: 0 },
  "ent:kb-wolfpack-Tz00006": { x: -800, y: 0 },
};
const host: OverlayHost = {
  nodePos: (id) => nodes[id] ?? null,
  hasNode: (id) => id in nodes,
  nodeColor: () => undefined,
  center: () => ({ x: 0, y: 0 }),
  colors: { node: "#888", edge: "#444", label: "#fff", hoverText: "#fff" },
  fontFamily: "sans-serif",
} as OverlayHost;

/** As wolfd's activity tap emits them (packages/wolfd activity-tap.ts), through the console's own parser. */
const wire = (verb: string, over: Record<string, unknown>) => {
  const r = parseActivityEvent({ v: 1, id: `e-${verb}-${Math.random()}`, pack: "p", ts: Date.now(), ttlMs: 60_000, verb, ...over });
  assert.equal(r.ok, true, `${verb} parses`);
  return r.ok ? r.event : (undefined as never);
};
const subActor = {
  kind: "subagent",
  wolf: "alpha",
  threadId: "alpha/sub-9",
  subagent: "scout",
  parentThreadId: FEATURE,
  title: "scout",
  workItem: "work-wolfpack-8LYFQ2L",
};

describe("a wolfd subagent on the map", () => {
  it("hangs off its feature's work node and is pulled to the KB entry it reads", () => {
    const g = globalThis as unknown as { Path2D?: unknown };
    g.Path2D = class {};
    try {
      const o = new LiveOverlay(() => {});
      const at = Date.now();
      o.dispatch({ type: "roster", wolves: ["alpha"], now: at });
      o.dispatch({ type: "threads", threads: [{ wolf: "alpha", id: FEATURE, title: "Graph live motion" }], now: at });
      o.dispatch({ type: "event", event: wire("thread-active", { actor: { kind: "thread", wolf: "alpha", threadId: FEATURE } }), now: at });
      o.dispatch({ type: "event", event: wire("subagent-spawned", { actor: subActor, target: { kind: "thread", id: FEATURE } }), now: at });
      let t = 0;
      const sub = () => o.items(host, 1, t).find((x) => x.kind === "subagent");
      for (let i = 0; i < 90; i++) {
        t += 16;
        o.step(t, 0.016, host, 1);
      }
      assert.ok(sub(), "the subagent satellite exists");
      assert.ok(sub()!.x > 400, `tethered to work:8LYFQ2L (x=${sub()!.x})`);
      o.dispatch({
        type: "event",
        event: wire("kb-read", { actor: subActor, domain: "wolfpack", target: { kind: "kb-entry", id: "kb-wolfpack-Tz00006", domain: "wolfpack" } }),
        now: Date.now(),
      });
      let min = Infinity;
      for (let i = 0; i < 90; i++) {
        t += 16;
        o.step(t, 0.016, host, 1);
        min = Math.min(min, sub()!.x);
      }
      assert.ok(min < 700, `stretches toward ent:kb-wolfpack-Tz00006 (min x=${min})`);
    } finally {
      delete g.Path2D;
    }
  });
});

describe("the home wolf among its threads", () => {
  it("floats toward the middle of its two feature hubs from a presence snapshot with a home thread", () => {
    const g = globalThis as unknown as { Path2D?: unknown };
    g.Path2D = class {};
    try {
      const o = new LiveOverlay(() => {});
      const at = Date.now();
      const entry = (verb: string, actor: Record<string, unknown>) => ({ event: wire(verb, { actor }), expiresAt: at + 60_000 });
      const snapshot = {
        v: 1 as const,
        pack: "p",
        at,
        wolves: [entry("wolf-online", { kind: "wolf", wolf: "alpha" })],
        threads: [
          entry("thread-active", { kind: "thread", wolf: "alpha", threadId: "alpha/home", title: "Home" }),
          entry("thread-active", { kind: "thread", wolf: "alpha", threadId: "alpha/feature-work-wolfpack-AAAAAAA", title: "A" }),
          entry("thread-active", { kind: "thread", wolf: "alpha", threadId: "alpha/feature-work-wolfpack-BBBBBBB", title: "B" }),
        ],
        subagents: [],
        owner: [],
      };
      o.dispatch({ type: "roster", wolves: ["alpha"], now: at });
      o.dispatch({ type: "snapshot", snapshot, now: at });
      let t = 0;
      for (let i = 0; i < 600; i++) {
        t += 16;
        o.step(t, 0.016, host, 1);
        o.items(host, 1, t);
      }
      const w = o.items(host, 1, t).find((x) => x.kind === "wolf")!;
      assert.ok(w.x > 100 && w.y > 100, `between its hubs (${w.x}, ${w.y})`);
      assert.ok(w.x < 700 && w.y < 700, `not on a hub (${w.x}, ${w.y})`);
    } finally {
      delete g.Path2D;
    }
  });
});

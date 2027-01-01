/** The live overlay keeps the frame loop alive while wolves float (the idle drift), so live motion does not die at rest. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseActivityEvent } from "@wolfpack/protocol";
import { LiveOverlay, liveSettingsOf, type OverlayHost } from "./live-overlay.ts";

test("with motion on and a wolf on the map the overlay keeps asking for frames; with live off it asks for none", () => {
  const o = new LiveOverlay(() => {});
  o.configure(liveSettingsOf({ live: { enabled: true, motion: "on" } }));
  o.dispatch({ type: "roster", wolves: ["beta"], now: Date.now() });
  assert.equal(o.needsFrames(performance.now()), true);
  o.configure(liveSettingsOf({ live: { enabled: false, motion: "on" } }));
  assert.equal(o.needsFrames(performance.now()), false);
});

test("Motion off stops the overlay needing frames; on keeps animating even when the OS asks for reduced motion", () => {
  const g = globalThis as { window?: unknown };
  const prev = g.window;
  g.window = { matchMedia: () => ({ matches: true }) }; // OS reduce-motion = true
  try {
    const o = new LiveOverlay(() => {});
    o.configure(liveSettingsOf({ live: { enabled: true, motion: "on" } }));
    o.dispatch({ type: "roster", wolves: ["beta"], now: Date.now() });
    assert.equal(o.needsFrames(performance.now()), true);
    o.configure(liveSettingsOf({ live: { enabled: true, motion: "off" } }));
    assert.equal(o.needsFrames(performance.now()), false);
  } finally {
    g.window = prev;
  }
});

test("a hidden tab asks for no frames", () => {
  const o = new LiveOverlay(() => {});
  o.configure(liveSettingsOf({ live: { enabled: true, motion: "on" } }));
  o.dispatch({ type: "roster", wolves: ["beta"], now: Date.now() });
  const g = globalThis as { document?: unknown };
  const prev = g.document;
  g.document = { hidden: true, addEventListener() {}, removeEventListener() {} };
  try {
    assert.equal(o.needsFrames(performance.now()), false);
  } finally {
    g.document = prev;
  }
});

test("an unfocused window stops the idle drift, and focus coming back starts drawing again", () => {
  const g = globalThis as { window?: unknown; document?: unknown };
  const prev = [g.window, g.document];
  let focused = false;
  const win = new EventTarget();
  g.window = win;
  g.document = Object.assign(new EventTarget(), { hidden: false, hasFocus: () => focused });
  let frames = 0;
  const o = new LiveOverlay(() => void frames++);
  try {
    o.configure(liveSettingsOf({ live: { enabled: true, motion: "on" } }));
    o.dispatch({ type: "roster", wolves: ["beta"], now: Date.now() });
    o.start();
    const host = { nodePos: () => null, hasNode: () => false, center: () => ({ x: 0, y: 0 }), colors: {} } as unknown as OverlayHost;
    for (let t = 16; t < 20_000 && o.needsFrames(t); t += 16) o.step(t, 0.016, host, 1);
    assert.equal(o.needsFrames(performance.now()), false);
    frames = 0;
    focused = true;
    win.dispatchEvent(new Event("focus"));
    assert.equal(frames, 1);
    assert.equal(o.needsFrames(performance.now()), true);
  } finally {
    o.stop();
    [g.window, g.document] = prev;
  }
});

/** Runs `body` with an unfocused window, a fake wall clock, and a working wolf whose badge rests against its feature hub, with one sub-agent. */
function held(body: (h: Held) => void, feature = "a/feature-work-wolfpack-AAAAAAA"): void {
  const g = globalThis as { window?: unknown; document?: unknown; Path2D?: unknown };
  const prev = [g.window, g.document, g.Path2D];
  const realNow = Date.now;
  let focused = false;
  let wall = 1_800_000_000_000;
  let t = 0;
  const win = new EventTarget();
  g.window = win;
  g.document = Object.assign(new EventTarget(), { hidden: false, hasFocus: () => focused });
  g.Path2D = class {};
  Date.now = () => wall;
  const o = new LiveOverlay(() => {});
  const host = {
    nodePos: (id: string) => (id === "work:AAAAAAA" ? { x: 400, y: 0 } : null),
    hasNode: (id: string) => id === "work:AAAAAAA",
    nodeColor: () => undefined,
    center: () => ({ x: 0, y: 0 }),
    colors: { node: "#888", edge: "#444", label: "#fff", hoverText: "#fff" },
    fontFamily: "sans-serif",
  } as OverlayHost;
  const send = (verb: string, actor: object, over: object = {}) => {
    const r = parseActivityEvent({ v: 1, id: `${verb}-${wall}`, pack: "p", ts: wall, ttlMs: 3_600_000, verb, actor, ...over });
    assert.equal(r.ok, true, verb);
    if (r.ok) o.dispatch({ type: "event", event: r.event, now: wall });
  };
  /** Frames as the canvas loop runs them: until the overlay asks for none; how many ran. */
  const run = (max = 900, always = false) => {
    let n = 0;
    do {
      wall += 16;
      t += 16;
      if (t % 960 === 0) o.dispatch({ type: "tick", now: wall }); // the overlay's own 1 s clock: expires pulses and trails
      o.step(t, 0.016, host, 0.8);
      o.items(host, 0.8, wall);
    } while (++n < max && (o.needsFrames(t) || always));
    return n;
  };
  try {
    o.configure(liveSettingsOf({ live: { enabled: true, motion: "on" } }));
    o.start();
    o.dispatch({ type: "roster", wolves: ["a", "b", "c"], now: wall });
    o.dispatch({ type: "threads", threads: [{ wolf: "a", id: feature, title: "f" }], now: wall });
    send("thread-active", { kind: "thread", wolf: "a", threadId: feature });
    send(
      "subagent-spawned",
      { kind: "subagent", wolf: "a", threadId: "a/sub-1", subagent: "scout", parentThreadId: feature, title: "scout" },
      { target: { kind: "thread", id: feature } },
    );
    body({
      run,
      send,
      where: () => o.items(host, 0.8, wall).map((i) => [i.kind, Math.round(i.x), Math.round(i.y)]),
      arcs: () => {
        const out: number[][] = [];
        const ctx: object = new Proxy(
          { arc: (x: number, y: number) => void out.push([x, y]), measureText: () => ({ width: 0 }) } as Record<string | symbol, unknown>,
          { get: (t, p) => t[p] ?? (() => ctx), set: () => true },
        );
        o.draw(ctx as CanvasRenderingContext2D, host, 0.8, t);
        return out;
      },
      pass: (ms) => void (wall += ms),
      focus: () => {
        focused = true;
        win.dispatchEvent(new Event("focus"));
      },
      wants: () => o.needsFrames(t),
    });
  } finally {
    o.stop();
    Date.now = realNow;
    [g.window, g.document, g.Path2D] = prev;
  }
}
interface Held {
  run: (max?: number, always?: boolean) => number;
  send: (verb: string, actor: object, over?: object) => void;
  where: () => [string, number, number][];
  /** The centres of every circle a frame drawn now would paint. */
  arcs: () => number[][];
  pass: (ms: number) => void;
  focus: () => void;
  wants: () => boolean;
}

test("unfocused, a working wolf and its sub-agent settle and then ask for no frames", () => {
  held(({ run, wants }) => {
    run(1200, true); // 19 s of frames, as events would force: the wolf comes to rest against its hub
    assert.equal(wants(), false);
  });
});

test("an event while unfocused is drawn and the loop stops again", () => {
  held(({ run, send, wants }) => {
    run(1200, true);
    send("needs-you", { kind: "thread", wolf: "a", threadId: "a/feature-work-wolfpack-AAAAAAA" });
    assert.equal(wants(), true);
    assert.ok(run() < 600);
  });
});

test("focus resumes the motion from where the held picture stood", () => {
  held(({ run, where, pass, focus, wants }) => {
    run(1200, true);
    const before = where();
    pass(47_000);
    focus();
    assert.deepEqual(where(), before);
    assert.equal(wants(), true);
    assert.equal(run(120), 120);
  });
});

test("unfocused, a sub-agent and its feature group pulled out go all the way back after the hold ends", () => {
  held(({ run, send, where }) => {
    run(1200, true);
    const rest = where().filter(([kind]) => kind !== "wolf");
    const target = { target: { kind: "work-item", id: "work-wolfpack-AAAAAAA" } };
    const thread = "a/feature-work-wolfpack-CCCCCCC";
    send("work-touch", { kind: "subagent", wolf: "a", threadId: "a/sub-1", subagent: "scout", parentThreadId: thread }, target);
    send("work-touch", { kind: "thread", wolf: "a", threadId: thread }, target);
    run(20_000); // through both holds (the longest is about 33 s), then until the loop stops
    const after = where().filter(([kind]) => kind !== "wolf");
    assert.equal(after.length, rest.length);
    after.forEach(([kind, x, y], i) => assert.ok(Math.hypot(x - rest[i]![1], y - rest[i]![2]) <= 2, `${kind} left at ${x},${y}: ${rest[i]}`));
  }, "a/feature-work-wolfpack-CCCCCCC");
});

test("unfocused, a new memory topic dot finishes its trip to the orbit before the loop stops", () => {
  held(({ run, send, arcs, pass }) => {
    run(1200, true);
    send("memory-observe", { kind: "wolf", wolf: "b" }, { detail: { count: 500, capacity: 1000 } });
    run();
    send("memory-consolidate", { kind: "wolf", wolf: "b" }, { detail: { topicIds: ["topic-1"] } });
    run();
    const left = arcs();
    pass(5000);
    const later = arcs();
    assert.equal(left.length, later.length);
    later.forEach(([x, y]) =>
      assert.ok(
        left.some(([a, b]) => Math.hypot(x! - a!, y! - b!) <= 2),
        `nothing was left at ${x},${y}`,
      ),
    );
  });
});

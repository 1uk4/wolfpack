import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createEventHub, type OpenArgs } from "./hub.ts";
import { attachLiveOverlay, type OverlayHost } from "../../systems/graph/views/live-attach.ts";
import type { LiveOverlay } from "../../systems/graph/views/canvas/live-overlay.ts";
import { DEFAULT_RENDER_SETTINGS } from "../../systems/graph/model/render-settings.ts";

/** One SSE connection the test feeds by hand; every open() is recorded. */
function fakeStream() {
  const opens: OpenArgs[] = [];
  const pushes: Array<(ev: unknown) => void> = [];
  const open = (a: OpenArgs): AsyncIterable<unknown> => {
    opens.push(a);
    const queue: unknown[] = [];
    let wake: (() => void) | undefined;
    pushes.push((ev) => {
      queue.push(ev);
      wake?.();
    });
    return {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          while (queue.length === 0)
            await new Promise<void>((r) => {
              wake = r;
              a.signal.addEventListener("abort", () => r(), { once: true });
            });
          if (a.signal.aborted) return;
          yield queue.shift();
        }
      },
    };
  };
  return { open, opens, pushes };
}

function stubRenderer() {
  const calls = {
    redraws: 0,
    overlay: undefined as LiveOverlay | null | undefined,
    saved: undefined as ReadonlyMap<string, { x: number; y: number }> | undefined,
    cbs: undefined as Parameters<OverlayHost["setOverlay"]>[1],
  };
  const host: OverlayHost = {
    setOverlay: (o, cbs) => {
      calls.overlay = o;
      calls.cbs = cbs;
    },
    // Like the renderer: the saved places go on to the attached overlay.
    setSavedWolves: (m) => {
      calls.saved = m;
      calls.overlay?.setSavedPositions(m);
    },
    requestRedraw: () => {
      calls.redraws++;
    },
  };
  return { host, calls };
}

const frame = (verb: string) => ({
  type: "pack.activity",
  at: "t",
  event: { v: 1, id: `e-${verb}`, pack: "p", ts: Date.now(), ttlMs: 60_000, actor: { kind: "thread", wolf: "alpha", threadId: "t1" }, verb },
});
const wait = () => new Promise((r) => setTimeout(r, 10));
const input = (host: OverlayHost, hub: ReturnType<typeof createEventHub>, over: Partial<Parameters<typeof attachLiveOverlay>[0]> = {}) => ({
  renderer: host,
  hub,
  settings: DEFAULT_RENDER_SETTINGS,
  privateView: false,
  wolves: [{ name: "alpha", machine: null, workspaces: [] }],
  threads: [],
  stored: {},
  persist: () => {},
  ...over,
});

describe("live overlay attachment", () => {
  it("subscribes to pack.activity through the hub (asking for activity frames) while attached, feeds frames to the overlay and stops asking when detached", async () => {
    const s = fakeStream();
    const hub = createEventHub({ open: s.open });
    const r = stubRenderer();
    const g = globalThis as unknown as { Path2D?: unknown };
    g.Path2D = class {};
    const host = {
      nodePos: () => null,
      hasNode: () => false,
      nodeColor: () => undefined,
      center: () => ({ x: 0, y: 0 }),
      colors: { node: "#888", edge: "#444", label: "#fff", hoverText: "#fff" },
      fontFamily: "sans-serif",
    };
    try {
      const att = attachLiveOverlay(input(r.host, hub));
      assert.equal(s.opens.at(-1)!.activity, true);
      const before = r.calls.redraws;
      s.pushes[0]!(frame("thread-active"));
      await wait();
      assert.ok(r.calls.redraws > before, "a live frame asks the renderer for a redraw");
      const o = r.calls.overlay!;
      for (let i = 0; i < 2; i++) o.step(i * 16, 0.016, host, 1);
      assert.deepEqual(
        o
          .items(host, 1, 32)
          .filter((x) => x.kind === "wolf")
          .map((w) => [w.wolf, w.working]),
        [["alpha", true]],
      );
      att.stop();
      assert.equal(r.calls.overlay, null);
      assert.deepEqual(hub.activeTopics(), []);
    } finally {
      delete g.Path2D;
      hub.close();
    }
  });

  it("a floating home wolf starts at its saved place, and at its den slot when nothing is saved", async () => {
    const g = globalThis as unknown as { Path2D?: unknown };
    g.Path2D = class {};
    const host = {
      nodePos: () => null,
      hasNode: () => false,
      nodeColor: () => undefined,
      center: () => ({ x: 0, y: 0 }),
      colors: { node: "#888", edge: "#444", label: "#fff", hoverText: "#fff" },
      fontFamily: "sans-serif",
    };
    const settle = async (stored: Record<string, { x: number; y: number }>) => {
      const hub = createEventHub({ open: fakeStream().open });
      const r = stubRenderer();
      const att = attachLiveOverlay(input(r.host, hub, { stored }));
      const o = r.calls.overlay!;
      o.dispatch({ type: "event", event: frame("thread-active").event as never, now: Date.now() });
      for (let i = 0; i < 2; i++) o.step(i * 16, 0.016, host, 1);
      const w = o.items(host, 1, 2 * 16).find((x) => x.kind === "wolf")!;
      att.stop();
      hub.close();
      return { x: w.x, y: w.y };
    };
    try {
      const saved = await settle({ "home:alpha": { x: 300, y: 200 } });
      const fresh = await settle({});
      assert.ok(Math.hypot(saved.x - 300, saved.y - 200) < 40, `near its saved place (${saved.x}, ${saved.y})`);
      assert.ok(Math.hypot(fresh.x - 300, fresh.y - 200) > 100, `not there when nothing was saved (${fresh.x}, ${fresh.y})`);
    } finally {
      delete g.Path2D;
    }
  });

  it("seeds the overlay with the presence snapshot on attach and again after a resync, so wolves already mid-thread show at once, each in its own palette colour (work-wolfpack-Oc7PlBj)", async () => {
    const g = globalThis as unknown as { Path2D?: unknown };
    g.Path2D = class {};
    const host = {
      nodePos: () => null,
      hasNode: () => false,
      nodeColor: () => undefined,
      center: () => ({ x: 0, y: 0 }),
      colors: { node: "#888", edge: "#444", label: "#fff", hoverText: "#fff" },
      fontFamily: "sans-serif",
    };
    const entry = (wolf: string) => ({
      expiresAt: Date.now() + 60_000,
      event: {
        v: 1,
        id: `s-${wolf}`,
        pack: "p",
        ts: Date.now() - 1000,
        ttlMs: 60_000,
        actor: { kind: "thread", wolf, threadId: `${wolf}/t1` },
        verb: "thread-active",
      },
    });
    let snap: unknown = { v: 1, pack: "p", at: Date.now(), wolves: [], subagents: [], owner: [], threads: [entry("alpha"), entry("beta")] };
    const s = fakeStream();
    const hub = createEventHub({ open: s.open });
    const r = stubRenderer();
    try {
      const att = attachLiveOverlay(
        input(r.host, hub, {
          presence: async () => snap as never,
          wolves: [
            { name: "alpha", machine: null, workspaces: [] },
            { name: "beta", machine: null, workspaces: [] },
          ],
        }),
      );
      await wait();
      const o = r.calls.overlay!;
      for (let i = 0; i < 2; i++) o.step(i * 16, 0.016, host, 1);
      const wolves = o.items(host, 1, 2 * 16).filter((x) => x.kind === "wolf");
      assert.deepEqual(wolves.map((w) => [w.wolf, w.working]).sort(), [
        ["alpha", true],
        ["beta", true],
      ]);
      assert.notEqual(wolves[0]!.color, wolves[1]!.color);
      assert.match(wolves[0]!.color, /^#[0-9a-f]{6}$/i);
      // A resync drops what the overlay knew; the next snapshot puts it back.
      snap = { v: 1, pack: "p", at: Date.now(), wolves: [], subagents: [], owner: [], threads: [entry("alpha")] };
      s.pushes[0]!({ type: "stream.resync" });
      await wait();
      for (let i = 2; i < 4; i++) o.step(i * 16, 0.016, host, 1);
      assert.equal(o.items(host, 1, 4 * 16).find((x) => x.kind === "wolf" && x.wolf === "alpha")?.working, true);
      att.stop();
    } finally {
      delete g.Path2D;
      hub.close();
    }
  });

  it("a presence read that fails is read again when the browser comes back online (work-wolfpack-Oc7PlBj)", async () => {
    const g = globalThis as unknown as { window?: unknown; Path2D?: unknown };
    const win = new EventTarget();
    g.window = win;
    g.Path2D = class {};
    let reads = 0;
    const hub = createEventHub({ open: fakeStream().open });
    const r = stubRenderer();
    try {
      const att = attachLiveOverlay(
        input(r.host, hub, {
          presence: async () => {
            reads++;
            if (reads === 1) throw Object.assign(new Error("down"), { status: 503 });
            return { v: 1, pack: "p", at: Date.now(), wolves: [], subagents: [], owner: [], threads: [] } as never;
          },
        }),
      );
      await wait();
      assert.equal(reads, 1);
      win.dispatchEvent(new Event("online"));
      await wait();
      assert.equal(reads, 2);
      att.stop();
    } finally {
      delete g.window;
      delete g.Path2D;
      hub.close();
    }
  });

  it("reads the pending KB queue on attach and every 20 s, gives it to the overlay's Home orbit, and stops reading when detached (work-wolfpack-UdenbHS)", async (ctx) => {
    ctx.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
    const hub = createEventHub({ open: fakeStream().open });
    const r = stubRenderer();
    let reads = 0;
    const queue = [{ wolf: "alpha", denTopicId: "d1", domain: "ops" }];
    const att = attachLiveOverlay(
      input(r.host, hub, {
        pending: async () => {
          reads++;
          return queue;
        },
      }),
    );
    const seen: unknown[] = [];
    const o = r.calls.overlay as unknown as { syncPending: (i: unknown) => void };
    const orig = o.syncPending.bind(o);
    o.syncPending = (i) => {
      seen.push(i);
      orig(i as never);
    };
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(reads, 1);
    assert.deepEqual(seen, [queue]);
    ctx.mock.timers.tick(20_000);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(reads, 2);
    att.stop();
    ctx.mock.timers.tick(60_000);
    assert.equal(reads, 2);
    hub.close();
  });

  it("hands the saved home and feature positions to the renderer and leaves other ids out", () => {
    const hub = createEventHub({ open: fakeStream().open });
    const r = stubRenderer();
    const att = attachLiveOverlay(input(r.host, hub, { stored: { "home:alpha": { x: 1, y: 2 }, "ent:x": { x: 9, y: 9 }, "feature:f1": { x: 3, y: 4 } } }));
    assert.deepEqual([...r.calls.saved!.entries()].sort(), [
      ["feature:f1", { x: 3, y: 4 }],
      ["home:alpha", { x: 1, y: 2 }],
    ]);
    att.stop();
    hub.close();
  });

  describe("overlay hover and select (the old live layer's card and clicks)", () => {
    const item = (kind: string, over: object = {}) =>
      ({
        kind,
        key: `${kind}:alpha/t1`,
        wolf: "alpha",
        threadId: "t1",
        x: 0,
        y: 0,
        r: 5,
        alpha: 1,
        needsYou: false,
        online: true,
        color: "#fff",
        label: "Fix the bug",
        ...over,
      }) as never;
    const hit = (it: never, ring = false) => ({ item: it, ring, sx: 10, sy: 20 });
    const setup = (over: Partial<Parameters<typeof attachLiveOverlay>[0]> = {}) => {
      const hub = createEventHub({ open: fakeStream().open });
      const r = stubRenderer();
      const cards: Array<{ title: string; pinned: boolean; action?: string } | null> = [];
      const opened: string[] = [];
      const att = attachLiveOverlay(
        input(r.host, hub, {
          onCard: (c: { card: { title: string; action?: { kind: string } }; pinned: boolean } | null) =>
            cards.push(c && { title: c.card.title, pinned: c.pinned, action: c.card.action?.kind }),
          onOpenThread: (w: string, t: string) => opened.push(`open ${w}/${t}`),
          onAnswer: (w: string, t: string) => opened.push(`answer ${w}/${t}`),
          ...over,
        } as never),
      );
      return {
        r,
        cards,
        opened,
        att,
        done: () => {
          att.stop();
          hub.close();
        },
      };
    };

    it("hovering shows an unpinned card and leaving clears it; a pinned card is not replaced by a hover", () => {
      const t = setup();
      t.r.calls.cbs!.onOverlayHover!(hit(item("thread")));
      t.r.calls.cbs!.onOverlayHover!(null);
      t.r.calls.cbs!.onOverlaySelect!(hit(item("thread")), "touch");
      t.r.calls.cbs!.onOverlayHover!(null);
      assert.deepEqual(t.cards, [
        { title: "Fix the bug", pinned: false, action: "open-thread" },
        null,
        { title: "Fix the bug", pinned: true, action: "open-thread" },
      ]);
      t.done();
    });

    it("a mouse click on a thread, feature or subagent opens its thread; a touch tap pins its card instead", () => {
      const t = setup();
      for (const k of ["thread", "feature", "subagent"]) t.r.calls.cbs!.onOverlaySelect!(hit(item(k)), "mouse");
      assert.deepEqual(t.opened, ["open alpha/t1", "open alpha/t1", "open alpha/t1"]);
      assert.deepEqual(t.cards, []);
      t.r.calls.cbs!.onOverlaySelect!(hit(item("feature")), "touch");
      assert.equal(t.cards.length, 1);
      t.done();
    });

    it("a click on an amber ring answers the thread waiting for the owner", () => {
      const t = setup();
      t.r.calls.overlay!.dispatch({
        type: "event",
        event: { ...frame("needs-you").event, actor: { kind: "thread", wolf: "alpha", threadId: "t1" } } as never,
        now: Date.now(),
      });
      t.r.calls.cbs!.onOverlaySelect!(hit(item("thread"), true), "mouse");
      assert.deepEqual(t.opened, ["answer alpha/t1"]);
      t.done();
    });

    it("a tap on a filed KB entry shows its summary unpinned", () => {
      const t = setup();
      t.r.calls.cbs!.onOverlaySelect!(hit(item("kb", { label: "Entry summary" })), "mouse");
      assert.deepEqual(t.cards, [{ title: "Entry summary", pinned: false, action: undefined }]);
      t.done();
    });

    it("the card's action runs: answer attaches, open-thread navigates", () => {
      const t = setup();
      t.att.runAction({ title: "", lines: [], action: { kind: "answer", label: "x", wolf: "alpha", threadId: "t9" } });
      t.att.runAction({ title: "", lines: [], action: { kind: "open-thread", label: "x", wolf: "beta", threadId: "t2" } });
      assert.deepEqual(t.opened, ["answer alpha/t9", "open beta/t2"]);
      t.done();
    });
  });

  it("the KB log's hover rings the flying topic or curator it names", () => {
    const hub = createEventHub({ open: fakeStream().open });
    const r = stubRenderer();
    const att = attachLiveOverlay(input(r.host, hub));
    const seen: unknown[] = [];
    (r.calls.overlay as unknown as { setKbFocus: (f: unknown) => void }).setKbFocus = (f) => seen.push(f);
    att.setKbFocus({ topicId: "tp1" });
    att.setKbFocus({ curator: true });
    att.setKbFocus({});
    assert.deepEqual(seen, [{ topicId: "tp1", curator: undefined }, { topicId: undefined, curator: true }, null]);
    att.stop();
    hub.close();
  });

  it("roster feature threads stay on the map when the pack graph refetches or a colour changes (the hub lists no threads)", () => {
    const g = globalThis as unknown as { Path2D?: unknown };
    g.Path2D = class {};
    const host = {
      nodePos: () => null,
      hasNode: () => false,
      nodeColor: () => undefined,
      center: () => ({ x: 0, y: 0 }),
      colors: { node: "#888", edge: "#444", label: "#fff", hoverText: "#fff" },
      fontFamily: "sans-serif",
    };
    const hub = createEventHub({ open: fakeStream().open });
    const r = stubRenderer();
    try {
      const att = attachLiveOverlay(input(r.host, hub, { connected: true }));
      const o = r.calls.overlay!;
      const feats = (n: number) => {
        o.step(n * 16, 0.016, host, 1);
        return o
          .items(host, 1, n * 16)
          .filter((x) => x.kind === "feature")
          .map((x) => x.threadId);
      };
      att.rosterThreads([
        { wolf: "alpha", id: "alpha/feature-work-wolfpack-8LYFQ2L", title: "Graph live motion" },
        { wolf: "alpha", id: "alpha/home", title: "Home" },
      ]);
      assert.deepEqual(feats(1), ["alpha/feature-work-wolfpack-8LYFQ2L"]);
      att.setWolfColors({ alpha: "red" });
      att.roster([{ name: "alpha", machine: null, workspaces: [] }], []);
      assert.deepEqual(feats(2), ["alpha/feature-work-wolfpack-8LYFQ2L"]);
      att.stop();
    } finally {
      delete g.Path2D;
      hub.close();
    }
  });

  it("a re-attached overlay starts with the console's idle feature threads (the page's roster effect does not re-run on re-attach)", () => {
    const g = globalThis as unknown as { Path2D?: unknown };
    g.Path2D = class {};
    const host = {
      nodePos: () => null,
      hasNode: () => false,
      nodeColor: () => undefined,
      center: () => ({ x: 0, y: 0 }),
      colors: { node: "#888", edge: "#444", label: "#fff", hoverText: "#fff" },
      fontFamily: "sans-serif",
    };
    const hub = createEventHub({ open: fakeStream().open });
    const r = stubRenderer();
    try {
      const att = attachLiveOverlay(
        input(r.host, hub, {
          connected: true,
          rosterThreads: [
            { wolf: "alpha", id: "alpha/feature-work-wolfpack-jrDK6lI", title: "Idle one" },
            { wolf: "alpha", id: "alpha/feature-work-wolfpack-O8KxSwF", title: "Idle two", closed: true },
          ],
        }),
      );
      const o = r.calls.overlay!;
      o.step(16, 0.016, host, 1);
      assert.deepEqual(
        o
          .items(host, 1, 16)
          .filter((x) => x.kind === "feature")
          .map((x) => x.threadId),
        ["alpha/feature-work-wolfpack-jrDK6lI"],
      );
      att.stop();
    } finally {
      delete g.Path2D;
      hub.close();
    }
  });

  it("wolves appear only once the hub has answered, in the colour the sidebar gives them (work-wolfpack-SMs6KN1)", () => {
    const g = globalThis as unknown as { Path2D?: unknown };
    g.Path2D = class {};
    const host = {
      nodePos: () => null,
      hasNode: () => false,
      nodeColor: () => undefined,
      center: () => ({ x: 0, y: 0 }),
      colors: { node: "#888", edge: "#444", label: "#fff", hoverText: "#fff" },
      fontFamily: "sans-serif",
    };
    const hub = createEventHub({ open: fakeStream().open });
    const r = stubRenderer();
    try {
      const att = attachLiveOverlay(input(r.host, hub, { connected: false, wolfColors: { alpha: "red" } }));
      const o = r.calls.overlay!;
      const wolves = (n: number) => {
        o.step(n * 16, 0.016, host, 1);
        return o.items(host, 1, n * 16).filter((x) => x.kind === "wolf");
      };
      assert.deepEqual(wolves(1), []);
      att.setConnected(true);
      const after = wolves(2);
      assert.deepEqual(
        after.map((w) => w.wolf),
        ["alpha"],
      );
      assert.equal(after[0]!.color, "#c93a45");
      att.stop();
    } finally {
      delete g.Path2D;
      hub.close();
    }
  });
});

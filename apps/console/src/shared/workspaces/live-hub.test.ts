import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createLiveHub } from "./live-hub.ts";

/** A fake event stream per open(): push frames, end it or fail it from the test. Timers are manual. */
function rig() {
  const streams: { wolf: string; signal: AbortSignal; push(f: unknown): void; fail(): void }[] = [];
  const timers: { at: number; fn: () => void; id: number }[] = [];
  let now = 0;
  let next = 1;
  const hub = createLiveHub({
    open: (wolf, signal) => {
      const q: unknown[] = [];
      let wake: (() => void) | null = null;
      let failed = false;
      const s = {
        wolf,
        signal,
        push: (f: unknown) => {
          q.push(f);
          wake?.();
        },
        fail: () => {
          failed = true;
          wake?.();
        },
      };
      streams.push(s);
      return (async function* () {
        for (;;) {
          if (failed) throw new Error("stream died");
          if (signal.aborted) return;
          if (q.length) {
            yield q.shift();
            continue;
          }
          await new Promise<void>((r) => {
            wake = r;
            signal.addEventListener("abort", () => r(), { once: true });
          });
        }
      })() as AsyncIterable<never>;
    },
    setTimeout: (fn, ms) => {
      const id = next++;
      timers.push({ at: now + ms, fn, id });
      return id;
    },
    clearTimeout: (id) => {
      const i = timers.findIndex((t) => t.id === id);
      if (i >= 0) timers.splice(i, 1);
    },
    pollMs: 10_000,
  });
  const tick = async (ms: number) => {
    now += ms;
    for (const t of timers.filter((x) => x.at <= now).sort((a, b) => a.at - b.at)) {
      timers.splice(timers.indexOf(t), 1);
      t.fn();
    }
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };
  const settle = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  return { hub, streams, tick, settle };
}

describe("workspace live hub", () => {
  it("shares one connection per wolf and closes it with the last subscriber", async () => {
    const r = rig();
    const a: string[] = [];
    const b: string[] = [];
    const offA = r.hub.subscribe("w1", (e) => a.push(e.type));
    const offB = r.hub.subscribe("w1", (e) => b.push(e.type));
    await r.settle();
    assert.equal(r.streams.length, 1);
    r.streams[0]!.push({ type: "resync" });
    await r.settle();
    assert.deepEqual([a, b], [["resync"], ["resync"]]);
    offA();
    assert.equal(r.streams[0]!.signal.aborted, false);
    offB();
    assert.equal(r.streams[0]!.signal.aborted, true);
  });

  it("ignores frame types it does not know", async () => {
    const r = rig();
    const got: string[] = [];
    r.hub.subscribe("w1", (e) => got.push(e.type));
    await r.settle();
    r.streams[0]!.push({ type: "workspace.rebuild", id: "x" });
    r.streams[0]!.push({ type: "hello", boot: "b", sets: [] });
    await r.settle();
    assert.deepEqual(got, ["hello"]);
  });

  it("reconnects with backoff and sends a resync once the stream is back", async () => {
    const r = rig();
    const got: string[] = [];
    r.hub.subscribe("w1", (e) => got.push(e.type));
    await r.settle();
    r.streams[0]!.push({ type: "hello", boot: "b", sets: [] });
    await r.settle();
    r.streams[0]!.fail();
    await r.settle();
    assert.equal(r.streams.length, 1);
    await r.tick(1000);
    assert.equal(r.streams.length, 2);
    r.streams[1]!.push({ type: "hello", boot: "b", sets: [] });
    await r.settle();
    assert.deepEqual(got, ["hello", "resync", "hello"]);
  });

  it("polls every 10 s (as resync) while the stream is down", async () => {
    const r = rig();
    const got: string[] = [];
    r.hub.subscribe("w1", (e) => got.push(e.type));
    await r.settle();
    r.streams[0]!.fail();
    await r.settle();
    await r.tick(10_000);
    assert.ok(got.filter((t) => t === "resync").length >= 1);
    const n = got.length;
    await r.tick(10_000);
    assert.ok(got.length > n);
  });

  it("stops for good when the wolf answers 404: no reconnect, no resync poll", async () => {
    let opens = 0;
    const timers: { at: number; fn: () => void }[] = [];
    const hub = createLiveHub({
      open: () => {
        opens++;
        return (async function* () {
          throw Object.assign(new Error("nf"), { status: 404 });
        })() as AsyncIterable<never>;
      },
      setTimeout: (fn, ms) => {
        const t = { at: ms, fn };
        timers.push(t);
        return t;
      },
      clearTimeout: (t) => {
        const k = timers.indexOf(t as never);
        if (k >= 0) timers.splice(k, 1);
      },
    });
    const got: string[] = [];
    hub.subscribe("old", (e) => got.push(e.type));
    for (let i = 0; i < 30; i++) await Promise.resolve();
    assert.equal(timers.length, 0);
    assert.equal(opens, 1);
    assert.deepEqual(got, []);
  });
});

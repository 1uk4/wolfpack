// Console presence (F17-5): a stable per-browser id, a send on focus/visibility (debounced), a 60 s heartbeat while visible, silence while hidden.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { consoleId, startPresence, type PresenceEnv } from "./presence.ts";

/** A clock and a document the test drives. */
function fakeEnv(visible = true) {
  let now = 0;
  let nextTimer = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const listeners = new Map<string, Set<() => void>>();
  const state = { visible };
  const env: PresenceEnv = {
    now: () => now,
    visible: () => state.visible,
    setTimer: (fn, ms) => {
      const id = nextTimer++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimer: (h) => {
      timers.delete(h as number);
    },
    on: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
      return () => listeners.get(type)!.delete(fn);
    },
  };
  return {
    env,
    state,
    /** Moves the clock, running due timers in order. */
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = end;
    },
    fire(type: string) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn();
    },
  };
}
const memoryStorage = () => {
  const m = new Map<string, string>();
  return {
    get: (k: string) => m.get(k) ?? null,
    set: (k: string, v: string) => {
      m.set(k, v);
    },
  };
};

describe("consoleId", () => {
  it("is the same on every call for one browser and matches the hub's id rule", () => {
    const storage = memoryStorage();
    const a = consoleId(storage, () => "0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d");
    assert.match(a, /^[A-Za-z0-9._-]{1,64}$/);
    assert.equal(
      consoleId(storage, () => "ffffffff-ffff-4fff-8fff-ffffffffffff"),
      a,
    );
    assert.equal(a, "console-0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d");
  });
});

describe("startPresence", () => {
  it("sends once at start, heartbeats every 30 s while visible, and stops sending while the tab is hidden", () => {
    const f = fakeEnv(true);
    const sent: string[] = [];
    startPresence({
      env: f.env,
      id: "c1",
      machine: "browser",
      send: async (id) => {
        sent.push(id);
      },
    });
    f.advance(300);
    assert.equal(sent.length, 1);
    f.advance(30_000);
    assert.equal(sent.length, 2);
    f.state.visible = false;
    f.fire("visibilitychange");
    f.advance(180_000);
    assert.equal(sent.length, 2);
    f.state.visible = true;
    f.fire("visibilitychange");
    f.advance(300);
    assert.equal(sent.length, 3);
    f.advance(30_000);
    assert.equal(sent.length, 4);
  });

  it("turns a burst of focus events into one send", () => {
    const f = fakeEnv(true);
    let n = 0;
    startPresence({
      env: f.env,
      id: "c1",
      machine: "browser",
      send: async () => {
        n++;
      },
    });
    f.advance(300);
    n = 0;
    f.fire("focus");
    f.fire("focus");
    f.fire("visibilitychange");
    f.advance(300);
    assert.equal(n, 1);
  });

  it("stops everything when stopped, and a failed send does not stop the heartbeat", () => {
    const f = fakeEnv(true);
    let n = 0;
    const stop = startPresence({
      env: f.env,
      id: "c1",
      machine: "browser",
      send: async () => {
        n++;
        throw new Error("hub down");
      },
    });
    f.advance(300);
    f.advance(30_000);
    assert.equal(n, 2);
    stop();
    f.fire("focus");
    f.advance(200_000);
    assert.equal(n, 2);
  });
});

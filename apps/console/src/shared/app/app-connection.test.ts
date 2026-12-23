import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { createConnectionStore, nextConnection, startProbeLoop, type ConnectionState } from "./connection.ts";

const t0 = Date.parse("2026-12-03T10:00:00Z");
const start: ConnectionState = { status: "connecting" };

describe("nextConnection", () => {
  it("goes connected on the first success", () => {
    assert.deepEqual(nextConnection(start, { type: "ok", at: t0 }, 15_000), { status: "connected" });
  });

  it("goes reconnecting on a failure and keeps the time of the first failure", () => {
    const a = nextConnection({ status: "connected" }, { type: "fail", at: t0 }, 15_000);
    assert.deepEqual(a, { status: "reconnecting", since: new Date(t0).toISOString() });
    const b = nextConnection(a, { type: "fail", at: t0 + 5_000 }, 15_000);
    assert.deepEqual(b, a);
  });

  it("goes unreachable once failures last past the threshold, still counting from the first failure", () => {
    const a = nextConnection({ status: "connected" }, { type: "fail", at: t0 }, 15_000);
    const b = nextConnection(a, { type: "fail", at: t0 + 15_000 }, 15_000);
    assert.deepEqual(b, { status: "unreachable", since: new Date(t0).toISOString() });
  });

  it("recovers to connected from unreachable on a success", () => {
    const down: ConnectionState = { status: "unreachable", since: new Date(t0).toISOString() };
    assert.deepEqual(nextConnection(down, { type: "ok", at: t0 + 60_000 }, 15_000), { status: "connected" });
  });

  it("treats the browser going offline as an immediate failure and online as no news", () => {
    const a = nextConnection({ status: "connected" }, { type: "offline", at: t0 }, 15_000);
    assert.equal(a.status, "reconnecting");
    assert.deepEqual(nextConnection(a, { type: "online", at: t0 + 1 }, 15_000), a);
  });
});

describe("createConnectionStore", () => {
  it("notifies subscribers only when the state changes", () => {
    let now = t0;
    const store = createConnectionStore({ unreachableAfterMs: 15_000, now: () => now });
    const seen: string[] = [];
    store.subscribe(() => seen.push(store.get().status));
    store.report("ok");
    store.report("ok");
    now += 1_000;
    store.report("fail");
    now += 20_000;
    store.report("fail");
    assert.deepEqual(seen, ["connected", "reconnecting", "unreachable"]);
  });
});

describe("banner timing", () => {
  it("turns Unreachable at since+15 s on its own timer, probes every 5 s while down, and returns to the 30 s beat on recovery", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: t0 });
    try {
      const store = createConnectionStore({ unreachableAfterMs: 15_000 });
      store.report("ok");
      let up = false;
      let probes = 0;
      const stop = startProbeLoop({
        connection: store,
        intervalMs: 30_000,
        retryMs: 5_000,
        probe: async () => {
          probes++;
          store.report(up ? "ok" : "fail");
        },
      });
      const tick = async (ms: number) => {
        mock.timers.tick(ms);
        await Promise.resolve();
        await Promise.resolve();
      };
      await tick(30_000); // the 30 s probe fails
      assert.equal(probes, 1);
      const since = new Date(t0 + 30_000).toISOString();
      assert.deepEqual(store.get(), { status: "reconnecting", since });
      await tick(5_000);
      await tick(5_000);
      assert.equal(probes, 3); // 5 s beat while down
      await tick(4_999);
      assert.equal(store.get().status, "reconnecting");
      await tick(1); // since+15 s: the timer flips it, whatever the probe beat
      assert.deepEqual(store.get(), { status: "unreachable", since });
      up = true;
      await tick(5_000); // first successful probe
      assert.deepEqual(store.get(), { status: "connected" });
      const n = probes;
      await tick(29_999);
      assert.equal(probes, n);
      await tick(1);
      assert.equal(probes, n + 1);
      stop();
    } finally {
      mock.timers.reset();
    }
  });

  it("cancels the Unreachable timer when the hub recovers first", () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: t0 });
    try {
      const store = createConnectionStore({ unreachableAfterMs: 15_000 });
      store.report("fail");
      mock.timers.tick(10_000);
      store.report("ok");
      mock.timers.tick(20_000);
      assert.deepEqual(store.get(), { status: "connected" });
    } finally {
      mock.timers.reset();
    }
  });
});

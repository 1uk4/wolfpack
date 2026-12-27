import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
const mem = new Map<string, string>();
const localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
};
Object.assign(globalThis, { window: Object.assign(dom.window, { localStorage }), document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });
Object.assign(globalThis, { localStorage });

const { createRuntime } = await import("./runtime.ts");
const { ConnectionBanner } = await import("./connection-banner.tsx");
const { routeGate } = await import("./pair-flow.ts");

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const realFetch = globalThis.fetch;
let root: Root | null = null;
afterEach(() => {
  globalThis.fetch = realFetch;
  mem.clear();
  if (root) act(() => root!.unmount());
  root = null;
});

/** A desktop runtime in direct mode, paired with a hub token and a signed token, whose workerd refuses every request with 401. */
async function directRuntime() {
  mem.set("wolfpack.hub-token", "hub-token");
  mem.set("wolfpack.hub-token.signed", "signed-token");
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).endsWith("/healthz")) return new Response("ok");
    return json(401, { error: { code: "unauthenticated", message: "no" } });
  }) as typeof fetch;
  return createRuntime([], { desktopBundle: true, directOrigin: "http://workerd.test", probeIntervalMs: 60_000 });
}

describe("a pack started by `wolfpack up` (no hub)", () => {
  it("is signed in without a token when wolfd answers the key list, and a hub (401) is not", async () => {
    const answer = (status: number) =>
      (async (input: RequestInfo | URL) => {
        if (String(input).endsWith("/healthz")) return new Response("ok");
        return String(input).includes("/v1/keys") && status === 200
          ? json(200, { local: true, keys: [] })
          : json(status, { error: { code: "unauthenticated", message: "no" } });
      }) as typeof fetch;
    globalThis.fetch = answer(200);
    const local = await createRuntime([], { desktopBundle: false, probeIntervalMs: 60_000 });
    await new Promise<void>((resolve) => {
      if (local.auth.get().local) resolve();
      else local.auth.subscribe(() => local.auth.get().local && resolve());
    });
    assert.equal(local.auth.get().paired, true);
    assert.equal(local.auth.get().local, true);
    local.dispose();
    globalThis.fetch = answer(401);
    const hub = await createRuntime([], { desktopBundle: false, probeIntervalMs: 60_000 });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(hub.auth.get().paired, false);
    hub.dispose();
  });
});

describe("a console that loads before wolfd is up", () => {
  it("becomes local once wolfd answers, with no repair prompt and no hub-only request after the flip", async () => {
    let up = false;
    const seen: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/healthz")) return new Response("ok");
      seen.push(url);
      if (!up) throw new TypeError("Failed to fetch");
      return url.includes("/v1/keys") ? json(200, { local: true, keys: [] }) : json(401, { error: { code: "unauthenticated", message: "no" } });
    }) as typeof fetch;
    const rt = await createRuntime([], { desktopBundle: false, probeIntervalMs: 60_000, retryProbeMs: 20 });
    await wait(60);
    assert.equal(rt.auth.get().local, undefined);
    assert.equal(rt.auth.get().repair, false);
    up = true;
    await new Promise<void>((resolve) => {
      if (rt.auth.get().local) resolve();
      else rt.auth.subscribe(() => rt.auth.get().local && resolve());
    });
    seen.length = 0;
    await rt.refresh();
    await wait(80);
    assert.deepEqual(seen, []);
    assert.equal(rt.auth.get().repair, false);
    rt.dispose();
  });
});

describe("a refused signed token in direct mode", () => {
  it("sets offlineRepair without a Reconnecting state, and paired() clears it and resumes the event hub", async () => {
    const rt = await directRuntime();
    let resumed = 0;
    const resume = rt.hub.resume.bind(rt.hub);
    rt.hub.resume = () => {
      resumed++;
      resume();
    };
    await rt.refresh();
    assert.equal(rt.auth.get().paired, true);
    assert.equal(rt.auth.get().offlineRepair, true);
    assert.notEqual(rt.connection.get().status, "reconnecting");
    rt.auth.paired();
    assert.equal(rt.auth.get().offlineRepair, undefined);
    assert.equal(resumed, 1);
    rt.dispose();
  });
});

describe("an outage with no event subscribers", () => {
  it("goes reconnecting, then unreachable, and back to connected when the hub answers again", async () => {
    mem.set("wolfpack.hub-token", "hub-token");
    let up = true;
    globalThis.fetch = (async () => {
      if (!up) throw new TypeError("Failed to fetch");
      return json(200, { value: null });
    }) as typeof fetch;
    const rt = await createRuntime([], { desktopBundle: false, probeIntervalMs: 15, retryProbeMs: 15, unreachableAfterMs: 40 });
    // Record every transition through the store's own subscription, so a slow timer cannot hide a state; no wall-clock sleeps.
    const seen: string[] = [];
    const waiters: Array<() => void> = [];
    rt.connection.subscribe(() => {
      const st = rt.connection.get().status;
      if (seen[seen.length - 1] !== st) seen.push(st);
      for (const w of waiters.splice(0)) w();
    });
    const until = (status: string) =>
      new Promise<void>((resolve) => {
        const check = () => {
          if (rt.connection.get().status === status) resolve();
          else waiters.push(check);
        };
        check();
      });
    try {
      await until("connected");
      up = false;
      await until("unreachable");
      up = true;
      await until("connected");
      assert.deepEqual(seen.slice(-3), ["reconnecting", "unreachable", "connected"]);
    } finally {
      rt.dispose();
    }
  });
});

describe("a failing thread stream", () => {
  it("does not raise the hub-wide Reconnecting state while the hub answers everything else", async () => {
    mem.set("wolfpack.hub-token", "hub-token");
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input).includes("/v1/threads/t1/stream")) throw new TypeError("Failed to fetch");
      return json(200, { value: null });
    }) as typeof fetch;
    const rt = await createRuntime([], { desktopBundle: false, probeIntervalMs: 60_000, retryProbeMs: 60_000 });
    await rt.client.prefs.read("x").catch(() => {}); // one ordinary request the hub answers: connected
    assert.equal(rt.connection.get().status, "connected");
    const ctl = new AbortController();
    const reading = (async () => {
      try {
        for await (const _ of rt.client.api.threads.stream({ path: { id: "t1" } }, { signal: ctl.signal })) void _;
      } catch {
        /* the stream gave up */
      }
    })();
    await wait(60);
    assert.equal(rt.connection.get().status, "connected");
    ctl.abort();
    await reading;
    rt.dispose();
  });
});

describe("the connection banner", () => {
  function show(props: Parameters<typeof ConnectionBanner>[0]): HTMLElement {
    const host = document.createElement("div");
    root = createRoot(host);
    act(() => {
      root!.render(<ConnectionBanner {...props} />);
    });
    return host;
  }

  it("offers to pair again for offline use, linking to the pair page", () => {
    const host = show({ state: { status: "connected" }, paired: true, offlineRepair: true });
    assert.match(host.textContent ?? "", /Pair again to use offline/);
    const link = host.querySelector("a");
    assert.equal(link?.getAttribute("href"), "#/pair");
    assert.match(link?.className ?? "", /min-h-11/);
  });

  it("says Not paired, not Connected, while the browser has no token", () => {
    const host = show({ state: { status: "connected" }, paired: false });
    assert.match(host.textContent ?? "", /Not paired/);
    assert.doesNotMatch(host.textContent ?? "", /Connected/);
    assert.equal(host.querySelector(".bg-emerald-500"), null);
  });
});

describe("routeGate with an offline re-pair pending", () => {
  it("keeps a paired browser on the pair page", () => {
    assert.equal(routeGate({ paired: true, path: "/pair", offlineRepair: true }), null);
  });
});

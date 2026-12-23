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
const { App } = await import("./app.tsx");

const tick = () => new Promise((r) => setTimeout(r, 10));
let root: Root | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
});

describe("static shell boot", () => {
  it("creates the runtime with a fake hub without throwing (the client id passes the SDK check)", async () => {
    const realFetch = globalThis.fetch;
    const sent: string[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      sent.push(new Headers(init?.headers).get("x-wolfpack-client") ?? "");
      return new Response("{}", { status: 404 });
    }) as typeof fetch;
    try {
      const rt = await createRuntime([], { desktopBundle: false });
      assert.equal(rt.client.isPaired(), false);
      await rt.client.api.health.get().catch(() => undefined);
      assert.match(sent.at(-1) ?? "", /^wolfpack-console\/\d+\.\d+\.\d+/);
      rt.dispose();
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("does not call the hub down when it relays a wolf's host being offline (503 with the machine's presence), but does for a bare 503", async () => {
    const realFetch = globalThis.fetch;
    let res: () => Response = () => new Response("{}", { status: 404 });
    globalThis.fetch = (async () => res()) as typeof fetch;
    try {
      const rt = await createRuntime([], { desktopBundle: false });
      res = () =>
        new Response(
          JSON.stringify({
            error: {
              code: "machine_offline",
              message: "wolf scout is offline: host box-1 is offline",
              details: { presence: "offline", host: "box-1" },
              requestId: "r-1",
            },
          }),
          { status: 503, headers: { "content-type": "application/json" } },
        );
      await rt.client.api.health.get().catch(() => undefined);
      assert.equal(rt.connection.get().status, "connected");
      res = () => new Response("Service Unavailable", { status: 503 });
      await rt.client.api.health.get().catch(() => undefined);
      assert.equal(rt.connection.get().status, "reconnecting");
      rt.dispose();
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("shows the error and a Retry button when the runtime cannot start, and boots on retry", async () => {
    let calls = 0;
    const create = (async () => {
      calls++;
      if (calls === 1) throw new Error("boom at boot");
      return new Promise(() => {}) as never; // never settles: stays on the loading page
    }) as typeof createRuntime;
    const host = document.createElement("div");
    root = createRoot(host);
    await act(async () => {
      root!.render(<App systems={[]} create={create} />);
      await tick();
    });
    assert.match(host.textContent ?? "", /boom at boot/);
    const retry = [...host.querySelectorAll("button")].find((b) => /retry/i.test(b.textContent ?? ""));
    assert.ok(retry, "a Retry button");
    assert.match(retry.className, /min-h-11/);
    await act(async () => {
      retry.click();
      await tick();
    });
    assert.equal(calls, 2);
    assert.match(host.textContent ?? "", /Loading/);
  });
  it("on a cold open with a paired browser and the hub down, renders only the unreachable page: no shell, no saved names", async () => {
    const realFetch = globalThis.fetch;
    localStorage.setItem("wolfpack.hub-token", "hub-token");
    globalThis.fetch = (async () => {
      throw new TypeError("network down");
    }) as typeof fetch;
    const host = document.createElement("div");
    Object.assign(window, { location: { pathname: "/", search: "", hash: "#/" }, history: { replaceState: () => undefined } });
    try {
      const create = ((systems, config) =>
        createRuntime(systems, { ...config, desktopBundle: true, directOrigin: "http://hub.test", probeIntervalMs: 60_000 })) as typeof createRuntime;
      root = createRoot(host);
      await act(async () => {
        root!.render(<App systems={[]} create={create} />);
        await tick();
        await tick();
      });
      const text = host.textContent ?? "";
      assert.match(text, /reach your pack/);
      assert.equal(host.querySelector("nav"), null);
      assert.doesNotMatch(text, /hub\.test|Settings|Threads/);
    } finally {
      globalThis.fetch = realFetch;
      localStorage.removeItem("wolfpack.hub-token");
    }
  });
  it("on a cold open with a paired browser and the first probe still pending, renders a bare splash: no shell, no page", async () => {
    const realFetch = globalThis.fetch;
    localStorage.setItem("wolfpack.hub-token", "hub-token");
    // Mode detection answers; the client's own requests (they carry the client header) never do.
    globalThis.fetch = ((_i: RequestInfo | URL, init?: RequestInit) =>
      new Headers(init?.headers).get("x-wolfpack-client") ? new Promise(() => {}) : Promise.resolve(new Response("{}", { status: 200 }))) as typeof fetch;
    const host = document.createElement("div");
    Object.assign(window, { location: { pathname: "/", search: "", hash: "#/" }, history: { replaceState: () => undefined } });
    try {
      const create = ((systems, config) =>
        createRuntime(systems, { ...config, desktopBundle: true, directOrigin: "http://hub.test", probeIntervalMs: 60_000 })) as typeof createRuntime;
      root = createRoot(host);
      await act(async () => {
        root!.render(<App systems={[]} create={create} />);
        await tick();
        await tick();
      });
      const text = host.textContent ?? "";
      assert.equal(host.querySelector("nav"), null);
      assert.doesNotMatch(text, /reach your pack|hub\.test|Settings|Threads/);
      assert.ok(host.querySelector('[aria-label="Connecting"]'), `got: ${host.innerHTML.slice(0, 300)}`);
    } finally {
      globalThis.fetch = realFetch;
      localStorage.removeItem("wolfpack.hub-token");
    }
  });
  it("in StrictMode with a paired browser and the hub answering, opens the app: neither the splash nor the page stays", async () => {
    const realFetch = globalThis.fetch;
    localStorage.setItem("wolfpack.hub-token", "hub-token");
    globalThis.fetch = (async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
    const host = document.createElement("div");
    Object.assign(window, { location: { pathname: "/", search: "", hash: "#/" }, history: { replaceState: () => undefined } });
    try {
      const create = ((systems, config) =>
        createRuntime(systems, { ...config, desktopBundle: true, directOrigin: "http://hub.test", probeIntervalMs: 60_000 })) as typeof createRuntime;
      root = createRoot(host);
      await act(async () => {
        root!.render(
          <React.StrictMode>
            <App systems={[]} create={create} />
          </React.StrictMode>,
        );
        await tick();
        await tick();
        await tick();
      });
      assert.equal(host.querySelector('[aria-label="Connecting"]'), null, host.innerHTML.slice(0, 200));
      assert.doesNotMatch(host.textContent ?? "", /reach your pack/);
    } finally {
      globalThis.fetch = realFetch;
      localStorage.removeItem("wolfpack.hub-token");
    }
  });
});

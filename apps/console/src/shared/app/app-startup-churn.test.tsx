/** Seam: the static App under startup churn (hub flapping, repair mode, a stale pairing link). Each must settle without React "Maximum update depth exceeded" (#185). Misses a real browser. */
import React, { act, StrictMode } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
const mem = new Map<string, string>();
const localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
};
const loc = { pathname: "/", search: "", _hash: "" };
const win = dom.window as unknown as Record<string, unknown>;
const location = {
  get pathname() {
    return loc.pathname;
  },
  get search() {
    return loc.search;
  },
  get hash() {
    return loc._hash;
  },
  set hash(h: string) {
    loc._hash = h.startsWith("#") ? h : `#${h}`;
    (dom.window as unknown as EventTarget).dispatchEvent(new dom.window.Event("hashchange"));
  },
};
const replaced: string[] = [];
const history = {
  replaceState: (_s: unknown, _t: string, url: string) => {
    replaced.push(url);
    const u = new URL(url, "http://x");
    loc.pathname = u.pathname;
    loc.search = u.search;
    loc._hash = u.hash;
  },
};
Object.assign(win, { localStorage, location, history });
Object.assign(globalThis, { window: dom.window, document: dom.document, localStorage, IS_REACT_ACT_ENVIRONMENT: true });
(globalThis as Record<string, unknown>).HashChangeEvent = dom.window.Event;
for (const k of ["KeyboardEvent", "MouseEvent", "Event", "HTMLElement", "Node"] as const) (globalThis as Record<string, unknown>)[k] = win[k];

const { App } = await import("./app.tsx");
const { createRuntime } = await import("./runtime.ts");
type Runtime = Awaited<ReturnType<typeof createRuntime>>;

const CODE = "AbC_-123AbC_-123";
const tick = () => new Promise((r) => setTimeout(r, 20));
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const realFetch = globalThis.fetch;
const realError = console.error;
let root: Root | null = null;
let errors: string[] = [];
let made: Runtime | null = null;

const create = (async (...a: Parameters<typeof createRuntime>) => {
  made = await createRuntime(...a);
  return made;
}) as typeof createRuntime;

async function open(hash: string, opts: { search?: string; token?: string } = {}): Promise<void> {
  loc.pathname = "/";
  loc.search = opts.search ?? "";
  loc._hash = hash;
  if (opts.token) mem.set("wolfpack.hub-token", opts.token);
  const host = document.createElement("div");
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <StrictMode>
        <App systems={[]} create={create} />
      </StrictMode>,
    );
    await tick();
    await tick();
    await tick();
  });
}
const noLoop = () =>
  assert.deepEqual(
    errors.filter((e) => /Maximum update depth|Minified React error #185/.test(e)),
    [],
  );

beforeEach(() => {
  console.error = (...a: unknown[]) => {
    errors.push(a.map(String).join(" "));
  };
});
afterEach(() => {
  console.error = realError;
  if (root) act(() => root!.unmount());
  root = null;
  made = null;
  globalThis.fetch = realFetch;
  mem.clear();
  errors = [];
  replaced.length = 0;
});

describe("startup churn", () => {
  it("a paired console survives the hub flapping reconnecting and connected", async () => {
    globalThis.fetch = (async () => json(200, {})) as typeof fetch;
    await open("#/", { token: "valid-token" });
    for (let i = 0; i < 40; i++)
      await act(async () => {
        made!.connection.report("fail");
        made!.connection.report("ok");
      });
    noLoop();
  });

  it("repair mode (every request refused, a signed token stored) settles on the pair page", async () => {
    mem.set("wolfpack.hub-token.signed", "signed-token");
    globalThis.fetch = (async () => json(401, { error: { code: "unauthenticated", message: "no" } })) as typeof fetch;
    await open("#/", { token: "stale-token" });
    await act(async () => {
      await made!.refresh();
      await tick();
    });
    noLoop();
    assert.match(loc._hash, /^#\/pair/);
  });

  it("a pairing link whose code is refused with a stale token stays settled on the pair page", async () => {
    globalThis.fetch = (async () => json(401, { error: { code: "unauthenticated", message: "no" } })) as typeof fetch;
    await open(`#/pair?code=${CODE}`, { token: "stale-token" });
    await act(async () => {
      made!.connection.report("fail");
      await tick();
      made!.connection.report("ok");
      await tick();
    });
    noLoop();
    assert.match(loc._hash, /^#\/pair/);
  });
});

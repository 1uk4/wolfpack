/** Seam: the static App mounted at a pairing link, with a real runtime over a fake hub. Misses a real browser's history and storage. */
import React, { act, StrictMode } from "react";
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

const CODE = "AbC_-123AbC_-123";
const tick = () => new Promise((r) => setTimeout(r, 20));
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const realFetch = globalThis.fetch;
let pairCodes: string[] = [];
let root: Root | null = null;

/** A hub that accepts a code once, answers 401 to any bearer but the new token, and 200 elsewhere. */
function fakeHub(): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith("/v1/pair")) {
      pairCodes.push(String((JSON.parse(String(init?.body)) as { code: string }).code));
      return pairCodes.length === 1 ? json(200, { token: "fresh-token", tokenId: "t1" }) : json(401, { error: { code: "unauthenticated", message: "used" } });
    }
    const auth = new Headers(init?.headers).get("authorization") ?? "";
    return auth === "Bearer fresh-token" || auth === "Bearer valid-token" ? json(200, {}) : json(401, { error: { code: "unauthenticated", message: "no" } });
  }) as typeof fetch;
}

async function open(hash: string, opts: { search?: string; token?: string } = {}): Promise<HTMLElement> {
  loc.pathname = "/";
  loc.search = opts.search ?? "";
  loc._hash = hash;
  if (opts.token) mem.set("wolfpack.hub-token", opts.token);
  const host = document.createElement("div");
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <StrictMode>
        <App systems={[]} />
      </StrictMode>,
    );
    await tick();
    await tick();
    await tick();
  });
  return host;
}

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  globalThis.fetch = realFetch;
  mem.clear();
  pairCodes = [];
  replaced.length = 0;
});

describe("a pairing link opened in the static console", () => {
  it("with no token fills the code, pairs once under StrictMode and removes the code from the URL", async () => {
    fakeHub();
    await open(`#/pair?code=${CODE}`);
    assert.deepEqual(pairCodes, [CODE]);
    assert.equal(mem.get("wolfpack.hub-token"), "fresh-token");
    assert.ok(replaced.length > 0 && replaced.every((u) => !u.includes(CODE)), "code stripped from the URL");
    assert.ok(!loc._hash.includes(CODE));
  });

  it("with a stale token clears it and pairs with the code", async () => {
    fakeHub();
    await open(`#/pair?code=${CODE}`, { token: "stale-token" });
    assert.deepEqual(pairCodes, [CODE]);
    assert.equal(mem.get("wolfpack.hub-token"), "fresh-token");
  });

  it("with a valid token still pairs from the link and does not bounce home before it has read the code", async () => {
    fakeHub();
    await open(`#/pair?code=${CODE}`, { token: "valid-token" });
    assert.deepEqual(pairCodes, [CODE]);
    assert.equal(mem.get("wolfpack.hub-token"), "fresh-token");
  });

  it("with a valid token stays on the pair page while the code is in flight, with the code still in the field", async () => {
    mem.set("wolfpack.hub-token", "valid-token");
    globalThis.fetch = (() => new Promise(() => {})) as typeof fetch;
    const host = await open(`#/pair?code=${CODE}`);
    assert.match(loc._hash, /^#\/pair/);
    assert.equal((host.querySelector("input") as HTMLInputElement | null)?.value, CODE);
  });

  it("shows the code in the field while the page is waiting on the hub", async () => {
    globalThis.fetch = (() => new Promise(() => {})) as typeof fetch;
    const host = await open(`#/pair?code=${CODE}`);
    const input = host.querySelector("input") as HTMLInputElement | null;
    assert.equal(input?.value, CODE);
  });

  it("takes the code from the page query (the legacy /?code=#/pair form)", async () => {
    fakeHub();
    await open("#/pair", { search: `?code=${CODE}` });
    assert.deepEqual(pairCodes, [CODE]);
    assert.ok(!loc.search.includes(CODE), "code stripped from the page query");
  });
});

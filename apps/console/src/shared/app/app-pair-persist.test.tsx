import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";

const dom = parseHTML("<html><body></body></html>");
const mem = new Map<string, string>();
let failWrites = false;
const localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => {
    if (failWrites) throw new Error("QuotaExceededError");
    mem.set(k, v);
  },
  removeItem: (k: string) => void mem.delete(k),
};
Object.assign(globalThis, { window: Object.assign(dom.window, { localStorage }), document: dom.document, localStorage });

const { createRuntime } = await import("./runtime.ts");
const { autoPair, pairPrefill } = await import("./pair-flow.ts");

const CODE = "AbC_-123AbC_-123";
const realFetch = globalThis.fetch;
let pairCalls = 0;
afterEach(() => {
  globalThis.fetch = realFetch;
  mem.clear();
  failWrites = false;
  pairCalls = 0;
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A hub that accepts a pairing code once; later pairs get 401. Every other route answers 200 with an empty pref. */
function fakeHub(): void {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).endsWith("/v1/pair")) {
      pairCalls++;
      return pairCalls === 1 ? json(200, { token: "hub-token-1", tokenId: "t1" }) : json(401, { error: { code: "unauthenticated", message: "used" } });
    }
    return json(200, {});
  }) as typeof fetch;
}

/** The link flow the pair page runs: autoPair on the runtime's client, as pair-view does. */
const link = (rt: Awaited<ReturnType<typeof createRuntime>>, code: string) =>
  autoPair(code, { pair: async (c) => void (await rt.client.pair(c, "This browser")), isPaired: () => rt.client.isPaired(), replaceUrl: () => {} });

describe("pairing from a link survives a reload", () => {
  it("a fresh runtime over the same storage boots paired with the token", async () => {
    fakeHub();
    const first = await createRuntime([], { desktopBundle: false, probeIntervalMs: 60_000 });
    assert.deepEqual(await link(first, CODE), { status: "paired" });
    first.dispose();
    const second = await createRuntime([], { desktopBundle: false, probeIntervalMs: 60_000 });
    assert.equal(second.auth.get().paired, true);
    assert.equal(mem.get("wolfpack.hub-token"), "hub-token-1");
    second.dispose();
  });

  it("the stripped URL carries no code, so a reload does not pair again", () => {
    assert.equal(pairPrefill("", "#/pair"), "");
    assert.equal(pairPrefill("", "#/"), "");
  });

  it("a second auto-pair with the used code fails without clearing the stored token", async () => {
    fakeHub();
    const rt = await createRuntime([], { desktopBundle: false, probeIntervalMs: 60_000 });
    assert.deepEqual(await link(rt, CODE), { status: "paired" });
    const again = await link(rt, CODE);
    assert.equal(again.status, "failed");
    assert.equal(mem.get("wolfpack.hub-token"), "hub-token-1");
    assert.equal(rt.client.isPaired(), true);
    rt.dispose();
  });

  it("reports a failure instead of success when the browser could not store the token", async () => {
    fakeHub();
    failWrites = true;
    const rt = await createRuntime([], { desktopBundle: false, probeIntervalMs: 60_000 });
    const r = await link(rt, CODE);
    assert.equal(r.status, "failed");
    assert.match((r as { error: string }).error, /could not save/i);
    rt.dispose();
  });
});

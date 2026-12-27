import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { createBrowserClient, memoryPrefsCache, memoryTokenStore } from "./browser.js";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function setup(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const sent: { method: string; url: string }[] = [];
  const cache = memoryPrefsCache();
  const c = createBrowserClient({
    baseUrl: "http://hub.test",
    store: memoryTokenStore("tok"),
    prefsCache: cache,
    fetch: async (u, init) => {
      sent.push({ method: init?.method ?? "GET", url: String(u) });
      return handler(String(u), init);
    },
  });
  return { c, sent, cache };
}
const down = (): never => {
  throw new TypeError("Failed to fetch");
};

describe("prefs helpers", () => {
  it("an online read returns the hub value and refreshes the device cache", async () => {
    const { c, cache } = setup(() => json(200, { value: { theme: "dark" } }));
    const r = await c.prefs.read("console.settings");
    expect(r).toMatchObject({ value: { theme: "dark" }, cached: false });
    expect((await cache.get("console.settings"))?.value).toEqual({ theme: "dark" });
  });

  it("an unreachable read returns the cached copy marked cached with its as-of time", async () => {
    let up = true;
    const { c } = setup(() => (up ? json(200, { value: [1, 2] }) : down()));
    const first = await c.prefs.read("console.sidebar");
    up = false;
    const r = await c.prefs.read("console.sidebar");
    expect(r).toEqual({ value: [1, 2], cached: true, asOf: first.asOf });
  });

  it("a fetch that rejects with a TypeError from another realm still counts as unreachable", async () => {
    let up = true;
    const { c } = setup(() => (up ? json(200, { value: 7 }) : (runInNewContext("throw new TypeError('Failed to fetch')") as never)));
    await c.prefs.read("console.sidebar");
    up = false;
    expect(await c.prefs.read("console.sidebar")).toMatchObject({ value: 7, cached: true });
  });

  it("a 4xx read is not treated as offline", async () => {
    const { c, cache } = setup(() => json(403, { error: { code: "forbidden", message: "no" } }));
    await cache.set("console.sidebar", { value: 1, asOf: "2026-01-01T00:00:00.000Z" });
    await expect(c.prefs.read("console.sidebar")).rejects.toMatchObject({ status: 403 });
  });

  it("a non-network error is not served from the cache", async () => {
    const { c, cache } = setup(() => {
      throw new Error("boom");
    });
    await cache.set("console.sidebar", { value: 1, asOf: "2026-01-01T00:00:00.000Z" });
    await expect(c.prefs.read("console.sidebar")).rejects.toThrow("boom");
  });

  it("an offline write is refused and nothing is queued for later", async () => {
    let up = false;
    const { c, sent } = setup(() => (up ? json(200, { value: 1 }) : down()));
    await expect(c.prefs.write("console.settings", { a: 1 })).rejects.toMatchObject({ name: "PrefsOfflineError" });
    up = true;
    await c.prefs.read("console.settings");
    expect(sent.filter((s) => s.method === "PUT")).toHaveLength(1); // only the refused attempt; no replay
  });

  it("a value over the 32 KB cap is refused before sending, naming the key and the cap", async () => {
    const { c, sent } = setup(() => json(200, { value: null }));
    const err = await c.prefs.write("console.graph-positions", "x".repeat(33 * 1024)).catch((e: Error) => e);
    expect(err).toMatchObject({ name: "PrefTooLargeError", capBytes: 32768 });
    expect((err as Error).message).toContain("console.graph-positions");
    expect((err as Error).message).toContain("32768");
    expect(sent).toHaveLength(0);
  });

  it("a hub over-cap reply maps to the same error", async () => {
    const { c } = setup(() => json(400, { error: { code: "invalid_request", message: "value too large (max 32768 bytes)" } }));
    await expect(c.prefs.write("console.settings", { a: 1 })).rejects.toMatchObject({ name: "PrefTooLargeError" });
  });
});

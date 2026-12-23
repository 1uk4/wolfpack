// wolfpack-test: no-cache
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createBrowserClient, memoryTokenStore, storageTokenStore } from "./browser.js";

const here = dirname(fileURLToPath(import.meta.url));

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("browser entry", () => {
  it("pair posts the code to /v1/pair as a browser device and stores the token; later requests carry it", async () => {
    const calls: { url: string; auth: string | null; body?: string }[] = [];
    const store = memoryTokenStore();
    const c = createBrowserClient({
      baseUrl: "http://hub.test",
      store,
      fetch: async (url, init) => {
        calls.push({ url: String(url), auth: new Headers(init?.headers).get("Authorization"), body: init?.body as string | undefined });
        return String(url).endsWith("/v1/pair") ? json(200, { token: "tok-alpha", tokenId: "id1" }) : json(200, { items: [], next: null, wolves: [] });
      },
    });
    expect(c.isPaired()).toBe(false);
    expect(await c.pair("code-1", "ranger phone")).toEqual({ tokenId: "id1" });
    expect(calls[0]!.url).toBe("http://hub.test/v1/pair");
    expect(JSON.parse(calls[0]!.body!)).toEqual({ code: "code-1", label: "ranger phone", kind: "browser" });
    expect(calls[0]!.auth).toBeNull();
    expect(store.get()).toBe("tok-alpha");
    await c.api.wolves.list();
    expect(calls[1]!.auth).toBe("Bearer tok-alpha");
  });

  it("a rejected code throws unauthenticated and stores nothing", async () => {
    const store = memoryTokenStore();
    const c = createBrowserClient({
      baseUrl: "http://hub.test",
      store,
      fetch: async () => json(401, { error: { code: "unauthenticated", message: "bad code" } }),
    });
    await expect(c.pair("nope", "demo")).rejects.toMatchObject({ code: "unauthenticated", status: 401 });
    expect(store.get()).toBeUndefined();
  });

  it("a 401 drops the token and fires the re-pair listener once", async () => {
    const store = memoryTokenStore("tok-alpha");
    const c = createBrowserClient({ baseUrl: "http://hub.test", store, fetch: async () => json(401, { error: { code: "unauthenticated", message: "no" } }) });
    let fired = 0;
    c.onRepair(() => {
      fired++;
    });
    await expect(c.api.wolves.list()).rejects.toMatchObject({ status: 401 });
    expect(store.get()).toBeUndefined();
    expect(c.isPaired()).toBe(false);
    expect(fired).toBe(1);
  });

  it("an event stream the hub closed for a revoked token ends in re-pair when its reconnect gets 401", async () => {
    const store = memoryTokenStore("tok-alpha");
    let n = 0;
    const c = createBrowserClient({
      baseUrl: "http://hub.test",
      store,
      streamRetryBaseMs: 1,
      fetch: async () => {
        if (n++ === 0)
          return new Response(
            new ReadableStream({
              start(ctl) {
                ctl.enqueue(new TextEncoder().encode("id: 1\ndata: {}\n\n"));
                ctl.close();
              },
            }),
            { status: 200, headers: { "content-type": "text/event-stream" } },
          );
        return json(401, { error: { code: "unauthenticated", message: "token revoked" } });
      },
    });
    let fired = 0;
    c.onRepair(() => {
      fired++;
    });
    await expect(
      (async () => {
        for await (const _ev of c.api.events.stream()) {
          /* drain */
        }
      })(),
    ).rejects.toMatchObject({ status: 401 });
    expect(fired).toBe(1);
    expect(store.get()).toBeUndefined();
  });

  it("in direct mode requests go to <origin>/direct with the hub-signed token, pairing still goes to the hub, and a 401 from workerd clears only the signed token and asks for an offline re-pair, not a full one", async () => {
    const calls: { url: string; auth: string | null }[] = [];
    let status = 200;
    const store = memoryTokenStore();
    const fetchFn: typeof fetch = async (url, init) => {
      calls.push({ url: String(url), auth: new Headers(init?.headers).get("Authorization") });
      return String(url).endsWith("/v1/pair")
        ? json(200, { token: "tok-alpha", tokenId: "id1", signedToken: "wpt1.sig.alpha" })
        : json(status, { items: [], next: null, wolves: [] });
    };
    const c = createBrowserClient({ baseUrl: "http://hub.test", mode: { mode: "direct", baseUrl: "http://127.0.0.1:7141/direct" }, store, fetch: fetchFn });
    await c.pair("code-1", "ranger phone");
    expect(store.get()).toBe("tok-alpha");
    expect(store.getSigned?.()).toBe("wpt1.sig.alpha");
    await c.api.wolves.list();
    expect(calls.map((x) => [x.url.replace(/\?.*/, ""), x.auth])).toEqual([
      ["http://hub.test/v1/pair", null],
      ["http://127.0.0.1:7141/direct/v1/wolves", "Bearer wpt1.sig.alpha"],
    ]);
    let repaired = 0;
    let offline = 0;
    c.onRepair(() => {
      repaired++;
    });
    c.onOfflineRepair(() => {
      offline++;
    });
    status = 401;
    await c.api.wolves.list().catch(() => undefined);
    expect([repaired, offline, store.get(), store.getSigned?.()]).toEqual([0, 1, "tok-alpha", undefined]);
  });

  it("the storage store reads, writes and clears through a localStorage-shaped object", () => {
    const m = new Map<string, string>();
    const s = storageTokenStore({ getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) });
    expect(s.get()).toBeUndefined();
    s.set("t");
    expect(s.get()).toBe("t");
    s.clear();
    expect(s.get()).toBeUndefined();
  });

  it("nothing the browser entry reaches imports node: or a Node built-in", () => {
    const seen = new Set<string>();
    const walk = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      const src = readFileSync(file, "utf8");
      for (const m of src.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
        const spec = m[1]!;
        const target =
          spec === "@wolfpack/protocol"
            ? resolve(here, "../../protocol/src/index.ts")
            : spec === "@wolfpack/work"
              ? resolve(here, "../../work/src/index.ts")
              : spec.startsWith(".")
                ? resolve(dirname(file), spec.replace(/\.js$/, ".ts"))
                : undefined;
        if (target && existsSync(target)) walk(target);
      }
    };
    walk(resolve(here, "browser.ts"));
    expect(seen.size).toBeGreaterThan(10);
    const bad: string[] = [];
    for (const f of seen) {
      const code = readFileSync(f, "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
      if (/["']node:|from\s+["'](fs|path|os|crypto|http|https|net|child_process|url|util|stream|buffer|zlib|events)["']|\bBuffer\b|\brequire\(/.test(code))
        bad.push(f.slice(here.length - 3));
    }
    expect(bad).toEqual([]);
  });
});

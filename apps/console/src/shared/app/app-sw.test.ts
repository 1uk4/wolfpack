import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

// sw.js runs as a classic worker script: give it the worker globals it reads, then load it once.
const origin = "https://hub.example";
type Handler = (event: Record<string, unknown>) => void;
const handlers: Record<string, Handler> = {};
const stores = new Map<string, Map<string, Response>>();
const opened: string[] = [];
let network: (url: string) => Promise<Response> = async () => {
  throw new TypeError("Failed to fetch");
};
let claimed = 0;

const keyOf = (r: unknown): string => (typeof r === "string" ? new URL(r, origin).href : String((r as { url: string }).url));
Object.assign(globalThis, {
  self: globalThis,
  location: { href: `${origin}/sw.js`, origin },
  importScripts: () => {},
  addEventListener: (type: string, fn: Handler) => {
    handlers[type] = fn;
  },
  skipWaiting: async () => {},
  clients: {
    claim: async () => {
      claimed++;
    },
  },
  caches: {
    open: async (name: string) => {
      opened.push(name);
      if (!stores.has(name)) stores.set(name, new Map());
      const s = stores.get(name)!;
      return {
        put: async (r: unknown, res: Response) => {
          s.set(keyOf(r), res);
        },
        keys: async () => [...s.keys()],
        delete: async (k: string) => s.delete(k),
      };
    },
    match: async (r: unknown) => {
      for (const s of stores.values()) {
        const hit = s.get(keyOf(r));
        if (hit) return hit;
      }
      return undefined;
    },
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
  },
  fetch: (input: unknown) => network(keyOf(input)),
});
await import(fileURLToPath(new URL("../../../static-shell/public/sw-rules.js", import.meta.url)));
await import(fileURLToPath(new URL("../../../static-shell/public/sw.js", import.meta.url)));

async function fire(type: string, event: Record<string, unknown>): Promise<unknown> {
  let result: Promise<unknown> = Promise.resolve();
  handlers[type]!({
    ...event,
    waitUntil: (p: Promise<unknown>) => {
      result = p;
    },
    respondWith: (p: Promise<unknown>) => {
      result = p;
    },
  });
  return result;
}

describe("service worker", () => {
  it("answers a navigation to an app path from the network, else the cached page, and never stores it", async () => {
    stores.set("wolfpack-shell-v2", new Map([[`${origin}/`, new Response("cached shell")]]));
    const nav = { request: { method: "GET", url: `${origin}/thread/abc`, mode: "navigate" } };
    network = async () => new Response("fresh page");
    assert.equal(await ((await fire("fetch", nav)) as Response).text(), "fresh page");
    network = async () => {
      throw new TypeError("Failed to fetch");
    };
    assert.equal(await ((await fire("fetch", nav)) as Response).text(), "cached shell");
    assert.deepEqual(opened, []);
  });

  it("does not keep a build asset the server marked no-store", async () => {
    stores.clear();
    const asset = (name: string) => ({ request: { method: "GET", url: `${origin}/_next/static/chunks/${name}`, mode: "no-cors" } });
    const reply = (cacheControl: string) => async () => {
      const res = new Response("x", { headers: { "cache-control": cacheControl } });
      const asSameOrigin = (r: Response) => Object.defineProperty(r, "type", { value: "basic" });
      const clone = res.clone.bind(res);
      res.clone = () => asSameOrigin(clone());
      return asSameOrigin(res);
    };
    network = reply("no-store");
    await fire("fetch", asset("torn.js"));
    network = reply("public, max-age=300");
    await fire("fetch", asset("whole.js"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual([...stores.get("wolfpack-shell-v2")!.keys()], [`${origin}/_next/static/chunks/whole.js`]);
  });

  it("removes every cache but the current one on activate, and the current one is named v2", async () => {
    stores.clear();
    stores.set("wolfpack-shell-v1", new Map());
    stores.set("wolfpack-shell-v2", new Map());
    stores.set("other-cache", new Map());
    await fire("activate", {});
    assert.deepEqual([...stores.keys()], ["wolfpack-shell-v2"]);
    assert.equal(claimed, 1);
  });
});

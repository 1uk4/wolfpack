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
const shown: { title: string; body: string; tag?: string; data: { key: string }; closed: boolean; close(): void }[] = [];
const windows: { focused: boolean; focus(): Promise<void>; postMessage(m: unknown): void }[] = [];
const openedWindows: string[] = [];

const keyOf = (r: unknown): string => (typeof r === "string" ? new URL(r, origin).href : String((r as { url: string }).url));
Object.assign(globalThis, {
  self: globalThis,
  location: { href: `${origin}/sw.js`, origin },
  importScripts: () => {},
  addEventListener: (type: string, fn: Handler) => {
    handlers[type] = fn;
  },
  skipWaiting: async () => {},
  registration: {
    showNotification: async (title: string, o: { body: string; tag?: string; data: { key: string } }) => {
      const n = { title, ...o, closed: false, close: () => void (n.closed = true) };
      shown.push(n);
    },
    getNotifications: async () => shown.filter((n) => !n.closed),
  },
  clients: {
    matchAll: async () => windows,
    openWindow: async (url: string) => void openedWindows.push(url),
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
        match: async (r: unknown) => s.get(keyOf(r))?.clone(),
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
const { forgetShown } = await import("../push/push-shown.ts");

// Web Locks as the page and the worker share them: one holder per name. The test runtime has none.
const held = new Map<string, Promise<unknown>>();
const request = (name: string, fn: () => Promise<unknown>) => {
  const run = (held.get(name) ?? Promise.resolve()).then(fn);
  held.set(
    name,
    run.catch(() => {}),
  );
  return run;
};
Object.defineProperty(globalThis.navigator, "locks", { value: { request }, configurable: true });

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

  const push = (data: unknown) => fire("push", { data: { json: () => (typeof data === "string" ? JSON.parse(data) : data) } });
  const onScreen = () => shown.filter((n) => !n.closed).map((n) => [n.title, n.body]);
  const note = (body: string) => ({ v: 1, title: "scout · Naming", body, tag: "card:scout:t1:c1" });

  it("shows every push, with a fallback for bad or missing data", async () => {
    shown.length = 0;
    await push("not json");
    await fire("push", { data: null });
    assert.deepEqual(onScreen(), [
      ["Wolfpack", "A wolf is waiting for an answer"],
      ["Wolfpack", "A wolf is waiting for an answer"],
    ]);
  });

  it("replaces the older notification of the same item and records it for the app, keeping 50", async () => {
    shown.length = 0;
    stores.clear();
    await push(note("Question: one"));
    await push(note("Question: two"));
    assert.deepEqual(onScreen(), [["scout · Naming", "Question: two"]]);
    for (let i = 0; i < 55; i++) await push({ ...note("n"), tag: `k${i}` });
    await fire("activate", {});
    const record = (await stores.get("wolfpack-push")!.get(`${origin}/__push/shown`)!.clone().json()) as { tag: string }[];
    assert.deepEqual([record.length, record[0]!.tag, record.at(-1)!.tag], [50, "k5", "k54"]);
  });

  it("closes an older notification that lost its tag", async () => {
    shown.length = 0;
    await push(note("Question: one"));
    delete shown[0]!.tag;
    await push(note("Question: two"));
    assert.deepEqual(onScreen(), [["scout · Naming", "Question: two"]]);
  });

  it("keeps every record when pushes arrive together while the page forgets one", async () => {
    stores.clear();
    await push({ ...note("n"), tag: "old" });
    await Promise.all([forgetShown(["old"]), push({ ...note("n"), tag: "a" }), push({ ...note("n"), tag: "b" })]);
    const record = (await stores.get("wolfpack-push")!.get(`${origin}/__push/shown`)!.clone().json()) as { tag: string }[];
    assert.deepEqual(record.map((s) => s.tag).sort(), ["a", "b"]);
  });

  it("on a tap focuses an open window and sends it the key, else opens the app at that key", async () => {
    const click = () => fire("notificationclick", { notification: { data: { key: "card:scout:t1:c1" }, close: () => {} } });
    await click();
    assert.deepEqual(openedWindows, ["/#/?need=card%3Ascout%3At1%3Ac1"]);
    const got: unknown[] = [];
    windows.push({ focused: false, focus: async () => void got.push("focus"), postMessage: (m) => void got.push(m) });
    await click();
    assert.deepEqual(got, ["focus", { type: "wolfpack.open-need", key: "card:scout:t1:c1" }]);
    assert.equal(openedWindows.length, 1);
  });

  it("renews a replaced subscription with the old options", async () => {
    const asked: unknown[] = [];
    (globalThis as unknown as { registration: { pushManager: unknown } }).registration.pushManager = { subscribe: async (o: unknown) => void asked.push(o) };
    await fire("pushsubscriptionchange", { oldSubscription: { options: { userVisibleOnly: true } } });
    assert.deepEqual(asked, [{ userVisibleOnly: true }]);
  });
});

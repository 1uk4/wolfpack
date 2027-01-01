import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mutations, pushState, resync, type PushBrowser, type PushDevice, type PushStatus } from "./push-service.ts";

const browser = { desktop: false, ios: false, installed: false, supported: true };
const hub: PushStatus = { publicKey: "AQID", subscribed: true };
const device: PushDevice = { permission: "granted", endpoint: "https://push.example/a", key: "AQID", saved: "https://push.example/a" };
const state = (o: { browser?: Partial<typeof browser>; hub?: Parameters<typeof pushState>[0]["hub"]; device?: Partial<PushDevice> }) =>
  pushState({ browser: { ...browser, ...o.browser }, hub: o.hub ?? hub, device: { ...device, ...o.device } });

describe("pushState", () => {
  it("hides the section without push: an older hub, the desktop app, a browser with none", () => {
    assert.equal(state({ hub: "none" }).kind, "hidden");
    assert.equal(state({ browser: { desktop: true } }).kind, "hidden");
    assert.equal(state({ browser: { supported: false } }).kind, "hidden");
  });

  it("asks an iPhone tab to install first, although it offers no push there", () => {
    assert.equal(state({ browser: { ios: true, supported: false } }).kind, "install");
    assert.equal(state({ browser: { ios: true, installed: true } }).kind, "on");
  });

  it("is on only when the hub holds this device's current subscription", () => {
    assert.deepEqual(state({}), { kind: "on" });
    assert.deepEqual(state({ hub: { ...hub, lastError: "the push service answered 403" } }), { kind: "on", lastError: "the push service answered 403" });
    assert.equal(state({ hub: { ...hub, subscribed: false } }).kind, "off");
    assert.equal(state({ device: { endpoint: null } }).kind, "off");
    assert.equal(state({ device: { key: "BBBB" } }).kind, "off");
    assert.equal(state({ device: { endpoint: "https://push.example/new" } }).kind, "off");
    assert.equal(state({ device: { permission: "denied" } }).kind, "blocked");
    assert.equal(state({ hub: "loading" }).kind, "loading");
    assert.equal(state({ hub: "failed" }).kind, "failed");
  });
});

function fakes(o: { key?: number[]; saved?: string | null; has?: boolean } = {}) {
  const log: unknown[] = [];
  let saved = o.saved ?? null;
  let resent: string | null = null;
  const sub = {
    endpoint: "https://push.example/a" as string,
    options: { applicationServerKey: new Uint8Array(o.key ?? [1, 2, 3]).buffer },
    toJSON: () => ({ endpoint: sub.endpoint, expirationTime: null, keys: { p256dh: "P", auth: "A" } }),
    unsubscribe: async () => (log.push("dropped"), (sub.endpoint = "https://push.example/b")),
  };
  const b: PushBrowser = {
    ...browser,
    permission: () => "granted",
    requestPermission: async () => "granted",
    subscription: async () => (o.has === false ? null : sub),
    subscribe: async (key) => (log.push(["subscribed with", [...key]]), sub),
    saved: { get: () => saved, set: (v) => void (saved = v) },
    resent: { get: () => resent, set: (v) => void (resent = v) },
  };
  const api = {
    push: {
      subscribe: async (a: { body: unknown }) => void log.push(["PUT", a.body]),
      unsubscribe: async () => void log.push("DELETE"),
    },
  } as never;
  return { log, api, b, saved: () => saved };
}
const PUT = ["PUT", { endpoint: "https://push.example/a", keys: { p256dh: "P", auth: "A" } }];

describe("turning push on and off", () => {
  it("subscribes with the hub's key and sends only the endpoint and the two keys", async () => {
    const f = fakes({ has: false });
    await mutations.turnOn(f.api, f.b).mutationFn({ permission: Promise.resolve("granted"), publicKey: "AQID" });
    assert.deepEqual(f.log, [["subscribed with", [1, 2, 3]], PUT]);
    assert.equal(f.saved(), "https://push.example/a");
  });

  it("does not count as saved a subscription the hub refused", async () => {
    const f = fakes({ has: false });
    const api = { push: { subscribe: async () => Promise.reject(new Error("refused")) } } as never;
    await assert.rejects(mutations.turnOn(api, f.b).mutationFn({ permission: Promise.resolve("granted"), publicKey: "AQID" }), /refused/);
    assert.equal(f.saved(), null);
  });

  it("does nothing when the permission is refused", async () => {
    const f = fakes({ has: false });
    await mutations.turnOn(f.api, f.b).mutationFn({ permission: Promise.resolve("denied"), publicKey: "AQID" });
    assert.deepEqual(f.log, []);
  });

  it("turns off at the hub, then in the browser", async () => {
    const f = fakes({ saved: "https://push.example/a" });
    await mutations.turnOff(f.api, f.b).mutationFn();
    assert.deepEqual(f.log, ["DELETE", "dropped"]);
    assert.equal(f.saved(), null);
  });
});

describe("resync at app start", () => {
  const run = async (o: Parameters<typeof fakes>[0], subscribed: boolean) => {
    const f = fakes(o);
    await resync(f.api, f.b, { publicKey: "AQID", subscribed });
    return f.log;
  };

  it("re-sends only what the owner turned on and the hub no longer holds or holds under an old address", async () => {
    assert.deepEqual(await run({ saved: "https://push.example/a" }, false), [PUT]);
    assert.deepEqual(await run({ saved: "https://push.example/old" }, true), [PUT]);
    assert.deepEqual(await run({ saved: "https://push.example/a" }, true), []);
    assert.deepEqual(await run({ saved: null }, false), []);
  });

  it("re-sends an endpoint only once: dropped again by the hub, the browser subscribes afresh", async () => {
    const f = fakes({ saved: "https://push.example/a" });
    const start = () => resync(f.api, f.b, { publicKey: "AQID", subscribed: false });
    await start();
    await start();
    assert.deepEqual(f.log, [
      PUT,
      "dropped",
      ["subscribed with", [1, 2, 3]],
      ["PUT", { endpoint: "https://push.example/b", keys: { p256dh: "P", auth: "A" } }],
    ]);
    assert.equal(f.saved(), "https://push.example/b");
  });

  it("reads the status again under a lock, so a second tab leaves the subscription the first just renewed", async () => {
    const f = fakes({ saved: "https://push.example/a" });
    let queue: Promise<unknown> = Promise.resolve();
    f.b.locks = { request: (_name, _o, cb) => (queue = queue.then(() => cb({}))) };
    let subscribed = false;
    const { push } = f.api as unknown as { push: { subscribe(a: { body: unknown }): Promise<void> } };
    const put = push.subscribe;
    Object.assign(push, {
      status: async () => ({ publicKey: "AQID", subscribed }),
      subscribe: async (a: { body: unknown }) => {
        await put(a);
        subscribed = true;
      },
    });
    f.b.resent.set("https://push.example/a");
    const stale = { publicKey: "AQID", subscribed: false };
    await Promise.all([resync(f.api, f.b, stale), resync(f.api, f.b, stale)]);
    assert.deepEqual(f.log, ["dropped", ["subscribed with", [1, 2, 3]], ["PUT", { endpoint: "https://push.example/b", keys: { p256dh: "P", auth: "A" } }]]);
  });

  it("drops a subscription made for another hub key", async () => {
    assert.deepEqual(await run({ saved: "https://push.example/a", key: [9] }, false), ["dropped"]);
  });
});

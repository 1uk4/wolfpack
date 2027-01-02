import { createDecipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NeedsYouItem } from "@wolfpack/protocol";
import { createNeedsYou } from "../activity/needs-you.js";
import { createNeedsYouStore } from "../activity/needs-you-store.js";
import type { PushFiles } from "../../ports/push-files.js";
import { createPushNotifier } from "./notifier.js";
import { createPushStore } from "./store.js";

const START = Date.parse("2026-12-01T10:00:00.000Z");
const SEC = 1000;
const MIN = 60 * SEC;

function browser(name: string) {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16);
  const endpoint = `https://web.push.apple.com/${name}`;
  const open = (body: Buffer) => {
    const sender = body.subarray(21, 86);
    const d = (ikm: Buffer, salt: Buffer, info: Buffer, n: number) => Buffer.from(hkdfSync("sha256", ikm, salt, info, n));
    const ikm = d(ecdh.computeSecret(sender), auth, Buffer.concat([Buffer.from("WebPush: info\0"), ecdh.getPublicKey(), sender]), 32);
    const salt = body.subarray(0, 16);
    const c = createDecipheriv(
      "aes-128-gcm",
      d(ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16),
      d(ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12),
    );
    c.setAuthTag(body.subarray(-16));
    const plain = Buffer.concat([c.update(body.subarray(86, -16)), c.final()]);
    return JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString()) as {
      title: string;
      body: string;
      tag: string;
    };
  };
  return {
    sub: {
      endpoint,
      p256dh: ecdh.getPublicKey().toString("base64url"),
      auth: auth.toString("base64url"),
    },
    open,
  };
}

const card = (callId: string, over: Partial<NeedsYouItem> = {}): NeedsYouItem => ({
  key: `card:alpha:alpha/home:${callId}`,
  kind: "card",
  raisedAt: new Date(Date.now()).toISOString(),
  headline: `question ${callId}`,
  wolf: "alpha",
  threadId: "alpha/home",
  threadTitle: "Home",
  ...over,
});

async function rig(names: string[] = ["phone"]) {
  const disk = new Map<string, string>();
  const files: PushFiles = {
    read: async (n) => disk.get(n),
    write: async (n, t) => {
      world.writes++;
      disk.set(n, t);
    },
    setAside: async () => {},
  };
  const browsers = new Map(names.map((n) => [n, browser(n)]));
  const devices = new Map([...names, "phone", "mac"].map((n) => [n, { owner: true }]));
  const world = {
    items: [] as NeedsYouItem[],
    hidden: undefined as NeedsYouItem[] | undefined,
    stale: [] as string[],
    status: 201,
    reads: 0,
    writes: 0,
    readFails: false,
    onSend: (_to: string): void | Promise<unknown> => {},
  };
  const sent: {
    to: string;
    tag: string;
    title: string;
    body: string;
    at: number;
  }[] = [];
  const store = await createPushStore(files, () => {});
  const build = (s: typeof store) =>
    createPushNotifier({
      store: s,
      read: async (hide) => {
        world.reads++;
        if (world.readFails) throw new Error("no answer");
        return {
          items: [...((hide && world.hidden) || world.items)],
          stale: world.stale,
        };
      },
      devices: () => devices,
      transport: async (url, init) => {
        const to = url.split("/").pop()!;
        const { title, body, tag } = browsers.get(to)!.open(init.body);
        sent.push({ to, title, body, tag, at: Date.now() - START });
        const { status } = world;
        await world.onSend(to);
        return status;
      },
      now: () => Date.now(),
      log: () => {},
    });
  let notifier = build(store);
  await store.keys();
  const subscribe = (token: string, as = token) => {
    if (!browsers.has(as)) browsers.set(as, browser(as));
    return notifier.subscribe(token, browsers.get(as)!.sub);
  };
  for (const n of names) await subscribe(n);
  notifier.start();
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  return {
    world,
    sent,
    devices,
    store,
    pass,
    disk,
    subscribe,
    async inUse(ms: number) {
      for (let t = 0; t < ms; t += 20 * SEC) {
        notifier.active("mac");
        await pass(20 * SEC);
      }
    },
    get notifier() {
      return notifier;
    },
    async raise(...items: NeedsYouItem[]) {
      world.items.push(...items);
      notifier.changed();
      await pass(10 * SEC);
    },
    async killAndStart() {
      notifier = build(await createPushStore(files, () => {}));
      notifier.start();
      await pass(10 * SEC);
    },
    async restart(beforeStart = (): void => {}) {
      await notifier.stop();
      notifier = build(await createPushStore(files, () => {}));
      beforeStart();
      notifier.start();
      await pass(10 * SEC);
    },
  };
}

beforeEach(() => void vi.useFakeTimers({ now: START }));
afterEach(() => void vi.useRealTimers());

describe("push notifier", () => {
  it("sends one push for a new item, and none again after a restart or a wolf going silent and returning", async () => {
    const r = await rig();
    const item = card("c1");
    await r.raise(item);
    expect(r.sent).toEqual([
      {
        to: "phone",
        title: "alpha \u00b7 Home",
        body: "Question: question c1",
        tag: item.key,
        at: 3 * SEC,
      },
    ]);
    await r.restart();
    r.world.items = [];
    r.world.stale = ["alpha"];
    await r.pass(30 * MIN);
    r.world.items = [item];
    r.world.stale = [];
    await r.pass(6 * MIN);
    expect(r.sent).toHaveLength(1);
  });

  it("forgets an item only after it has been gone ten minutes", async () => {
    const r = await rig();
    const loop: NeedsYouItem = {
      key: "loop:work-a-1",
      kind: "loop",
      raisedAt: new Date().toISOString(),
      headline: "Loop failed",
    };
    await r.raise(loop);
    r.world.items = [];
    r.notifier.changed();
    await r.pass(5 * MIN);
    await r.raise(loop);
    expect(r.sent).toHaveLength(1);
    r.world.items = [];
    await r.pass(20 * MIN);
    await r.raise({ ...loop, raisedAt: new Date().toISOString() });
    expect(r.sent).toHaveLength(2);
  });

  it("sends nothing for what waited at subscribe time, was old when a long-unread wolf returned, is a tool ask, or was answered first", async () => {
    const r = await rig([]);
    r.world.items = [card("waiting", { raisedAt: "2099-01-01T00:00:00.000Z" })];
    await r.subscribe("phone");
    await r.raise(
      card("tool", {
        card: { tool: "ask", fields: [], meta: { row: "tool-ask" } } as never,
      }),
    );
    r.world.items.push(card("answered"));
    r.notifier.changed();
    await r.pass(SEC);
    r.world.items = [];
    await r.pass(10 * SEC);
    const late = card("late");
    r.world.stale = ["alpha"];
    await r.pass(25 * 60 * MIN);
    r.world.stale = [];
    await r.raise(late);
    expect(r.sent).toEqual([]);
  });

  it("pushes what appears after subscribing however far behind the wolf's clock is", async () => {
    const r = await rig();
    await r.pass(48 * 60 * MIN);
    await r.raise(card("c1", { raisedAt: "2026-11-01T00:00:00.000Z" }));
    expect(r.sent).toHaveLength(1);
  });

  it.each([
    ["the first read fails", { readFails: true }],
    ["the wolf is silent", { stale: ["alpha"] }],
  ])("does not push old items later when %s at subscribe time", async (_name, trouble) => {
    const r = await rig([]);
    Object.assign(r.world, trouble);
    await r.subscribe("phone");
    r.world.readFails = false;
    r.world.stale = [];
    await r.raise(card("old"));
    expect(r.sent).toEqual([]);
    await r.raise(card("new"));
    expect(r.sent.map((s) => s.body)).toEqual(["Question: question new"]);
  });

  it("pushes only what was raised after subscribing when a wolf that was silent then returns", async () => {
    const r = await rig([]);
    r.world.stale = ["alpha"];
    await r.subscribe("phone");
    const older = card("older");
    const undated = card("undated", { raisedAt: "" });
    await r.pass(20 * MIN);
    r.world.stale = [];
    await r.raise(older, undated, card("later"));
    expect(r.sent.map((s) => s.body)).toEqual(["Question: question later"]);
  });

  it("does not push a silent wolf's cached card that is still listed", async () => {
    const r = await rig();
    r.world.stale = ["alpha"];
    await r.raise(card("cached"));
    expect(r.sent).toEqual([]);
  });

  it("does not read at all while nothing is subscribed", async () => {
    const r = await rig([]);
    await r.raise(card("c1"));
    await r.pass(20 * MIN);
    expect(r.world.reads).toBe(0);
  });

  it("holds every device's pushes while any console is in use and sends them once it goes idle", async () => {
    const r = await rig(["phone", "guest"]);
    r.devices.set("mac", { owner: false });
    r.notifier.active("mac");
    await r.raise(card("c1"));
    await r.inUse(2 * MIN);
    expect(r.sent).toEqual([]);
    await r.pass(MIN);
    expect(r.sent.map((s) => s.to).sort()).toEqual(["guest", "phone"]);
  });

  it("sends an item held for 15 minutes with a console still in use, a restart not lengthening it", async () => {
    const r = await rig();
    r.notifier.active("mac");
    await r.raise(card("c1"));
    await r.inUse(8 * MIN);
    await r.restart(() => r.notifier.active("mac"));
    await r.inUse(6 * MIN);
    expect(r.sent).toEqual([]);
    await r.inUse(2 * MIN);
    expect(r.sent).toHaveLength(1);
  });

  it("keeps `since` when a token replaces its subscription and sends what it is owed to the new one", async () => {
    const r = await rig();
    const { since } = r.store.state().subs[0]!;
    r.notifier.active("mac");
    await r.raise(card("c1"));
    await r.subscribe("phone", "renewed");
    expect(r.store.state().subs[0]!.since).toBe(since);
    await r.pass(2 * MIN);
    expect(r.sent.map((s) => s.to)).toEqual(["renewed"]);
    await r.store.remove("phone");
    await r.subscribe("phone", "renewed");
    expect(r.store.state().subs[0]!.since).not.toBe(since);
  });

  it.each([410, 400])("leaves a subscription replaced during a send alone when the old one answers %i", async (status) => {
    const r = await rig();
    r.world.status = status;
    r.world.onSend = (to) => (to === "phone" ? new Promise((done) => setTimeout(done, 4 * SEC)) : undefined);
    r.world.items = [card("c1")];
    r.notifier.changed();
    await r.pass(4 * SEC);
    r.world.status = 201;
    await r.subscribe("phone", "renewed");
    await r.pass(4 * SEC);
    expect(r.store.state().subs[0]).not.toHaveProperty("lastError");
    await r.pass(30 * SEC);
    expect(r.sent.map((s) => s.to)).toEqual(["phone", "renewed"]);
  });

  it("goes on with other devices while one device's push service hangs", async () => {
    const r = await rig(["phone", "guest"]);
    r.world.onSend = (to) => (to === "phone" ? new Promise(() => {}) : undefined);
    await r.raise(card("c1"));
    await r.raise(card("c2"));
    expect(r.sent.filter((s) => s.to === "guest").map((s) => s.body)).toEqual(["Question: question c1", "Question: question c2"]);
  });

  it("does not send an item answered while an earlier send was slow", async () => {
    const r = await rig();
    r.world.onSend = () => new Promise((done) => setTimeout(done, 8 * SEC));
    r.world.items = [card("c1"), card("c2")];
    r.notifier.changed();
    await r.pass(4 * SEC);
    r.world.items.pop();
    await r.pass(MIN);
    expect(r.sent.map((s) => s.body)).toEqual(["Question: question c1"]);
  });

  it("stops a device's run at the first transient failure", async () => {
    const r = await rig();
    r.world.status = 503;
    await r.raise(card("c1"), card("c2"));
    expect(r.sent).toHaveLength(1);
  });

  it("reads once more for all slow devices together, once for the owner's text and once hidden", async () => {
    const r = await rig(["phone", "tablet", "guest", "other"]);
    r.devices.set("guest", { owner: false });
    r.devices.set("other", { owner: false });
    r.world.onSend = () => new Promise((done) => setTimeout(done, 8 * SEC));
    r.world.reads = 0;
    r.world.items = [card("c1"), card("c2")];
    r.notifier.changed();
    await r.pass(12 * SEC);
    expect(r.sent).toHaveLength(8);
    expect(r.world.reads).toBe(4);
  });

  it("tries a new item at once while another waits to be retried, and goes back to the wait if it fails", async () => {
    const r = await rig();
    r.world.status = 503;
    await r.raise(card("c1"));
    await r.pass(140 * SEC);
    await r.pass(20 * SEC);
    const before = r.sent.length;
    await r.raise(card("c2"));
    await r.pass(5 * MIN);
    expect(r.sent.slice(before).map((s) => s.body)).toEqual(["Question: question c2"]);
    r.world.status = 201;
    await r.raise(card("c3"));
    await r.pass(20 * SEC);
    expect(r.sent.slice(before + 1).map((s) => s.body)).toEqual(["Question: question c3", "Question: question c1", "Question: question c2"]);
  });

  it("does not send again what went out before the hub was killed midway", async () => {
    const r = await rig();
    r.world.onSend = () => (r.sent.length === 2 ? new Promise(() => {}) : undefined);
    await r.raise(card("c1"), card("c2"));
    await r.killAndStart();
    expect(r.sent.map((s) => s.body)).toEqual(["Question: question c1", "Question: question c2", "Question: question c2"]);
  });

  it("reads a damaged pending mark as everything, and goes on pushing", async () => {
    const r = await rig();
    await r.notifier.stop();
    const saved = JSON.parse(r.disk.get("state.json")!);
    saved.subs[0].pending = 5;
    r.disk.set("state.json", JSON.stringify(saved));
    r.world.items = [card("waiting")];
    await r.restart();
    await r.pass(10 * MIN);
    await r.raise(card("new"));
    expect(r.sent.map((s) => s.body)).toEqual(["Question: question new"]);
  });

  it("skips an item whose key does not fit a push and cuts a long title between characters", async () => {
    const r = await rig();
    await r.raise(card("k".repeat(4000)), card("c2", { threadTitle: `${"x".repeat(191)}\u{1F600}` }));
    expect(r.sent.map((s) => s.title)).toEqual([`alpha \u00b7 ${"x".repeat(191)}`]);
  });

  it("gives a device that is not the owner's the text that device would read", async () => {
    const r = await rig(["phone", "guest"]);
    r.devices.set("guest", { owner: false });
    const item = card("c1", { headline: "the private question" });
    r.world.hidden = [{ ...item, headline: "Message" }];
    await r.raise(item);
    expect(r.sent.map((s) => [s.to, s.body]).sort()).toEqual([
      ["guest", "Question: Message"],
      ["phone", "Question: the private question"],
    ]);
  });

  it("drops a subscription the push service says is gone", async () => {
    const r = await rig();
    r.world.status = 410;
    await r.raise(card("c1"));
    expect(r.store.state().subs).toEqual([]);
  });

  it("drops a revoked device's subscription before sending to it", async () => {
    const r = await rig();
    r.devices.delete("phone");
    await r.raise(card("c1"));
    expect(r.sent).toEqual([]);
    expect(r.store.state().subs).toEqual([]);
  });

  it("stops sending to a device whose token is revoked between two sends", async () => {
    const r = await rig();
    r.world.onSend = () => void r.devices.delete("phone");
    await r.raise(card("c1"), card("c2"));
    expect(r.sent).toHaveLength(1);
    expect(r.store.state().subs).toEqual([]);
  });

  it("retries a failing push after 30 s, 2 min and 10 min, keeps the error, and gives up", async () => {
    const r = await rig();
    r.world.status = 503;
    await r.raise(card("c1"));
    await r.pass(60 * MIN);
    expect(r.sent.map((s) => s.at - r.sent[0]!.at)).toEqual([0, 30 * SEC, 150 * SEC, 750 * SEC]);
    expect(r.store.state().subs[0]!.lastError).toBe("the push service answered 503");
  });

  it("retries a push the service timed out, like one it could not be reached for", async () => {
    const r = await rig();
    r.world.status = 408;
    await r.raise(card("c1"));
    await r.pass(MIN);
    expect(r.sent.map((s) => s.at - r.sent[0]!.at)).toEqual([0, 30 * SEC]);
  });

  it("stops retrying once the item is answered", async () => {
    const r = await rig();
    r.world.status = 503;
    await r.raise(card("c1"));
    r.world.items = [];
    await r.pass(60 * MIN);
    expect(r.sent).toHaveLength(1);
  });
});

async function shared(fanoutMs = 0) {
  const disk = new Map<string, string>();
  const files: PushFiles = { read: async (n) => disk.get(n), write: async (n, t) => void disk.set(n, t), setAside: async () => {} };
  const phone = browser("phone");
  const wolf = { cards: [] as unknown[], fanouts: 0, offline: false };
  const makeNeedsYou = () =>
    createNeedsYou({
      store: createNeedsYouStore(files, () => {}),
      readWolves: async () => {
        wolf.fanouts++;
        const cards = [...wolf.cards];
        if (fanoutMs) await new Promise((done) => setTimeout(done, fanoutMs));
        const answers = new Map(wolf.offline ? [] : [["alpha", { cards, threads: [] }]]);
        return { answers, unavailable: wolf.offline ? ["alpha"] : [], wolves: ["alpha"] };
      },
      pendingRequests: () => [],
      now: () => Date.now(),
    });
  let ny = makeNeedsYou();
  const sent: string[] = [];
  const build = async () => {
    const store = await createPushStore(files, () => {});
    await store.keys();
    return createPushNotifier({
      store,
      read: (hideMessageText, since) => ny.read({ all: true, hideMessageText }, { limit: Number.MAX_SAFE_INTEGER }, since),
      devices: () => new Map([["phone", { owner: true }]]),
      transport: async (_url, init) => {
        sent.push(phone.open(init.body).tag.split(":").pop()!);
        return 201;
      },
      now: () => Date.now(),
      log: () => {},
    });
  };
  let notifier = await build();
  const subscribed = notifier.subscribe("phone", phone.sub);
  await vi.advanceTimersByTimeAsync(fanoutMs);
  await subscribed;
  notifier.start();
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const raise = (callId: string) => {
    wolf.cards.push({ callId, threadId: "alpha/home", raisedAt: new Date().toISOString(), card: { tool: "ask", fields: [] } });
    notifier.changed();
  };
  return {
    wolf,
    sent,
    pass,
    raise,
    console: () => void ny.read({ all: true }, {}),
    changed: () => notifier.changed(),
    async restart() {
      await notifier.stop();
      ny = makeNeedsYou();
      notifier = await build();
      notifier.start();
    },
  };
}

describe("push notifier on a shared needs-you answer", () => {
  async function runDue(fanoutMs = 0) {
    const r = await shared(fanoutMs);
    await r.pass(15 * SEC);
    r.raise("first");
    await r.pass(8 * SEC);
    r.changed();
    await r.pass(4.3 * SEC);
    return r;
  }

  it("pushes an item that an early run would have missed in an answer shared from before it", async () => {
    const r = await runDue();
    r.console();
    await r.pass(100);
    r.raise("second");
    await r.pass(5 * SEC);
    expect(r.sent).toEqual(["first", "second"]);
  });

  it("pushes an item raised while the answer an early run joins was already being read", async () => {
    const r = await runDue(2 * SEC);
    r.console();
    await r.pass(100);
    r.raise("second");
    await r.pass(10 * SEC);
    expect(r.sent).toEqual(["first", "second"]);
  });

  it("pushes an item folded into the first run after a restart", async () => {
    const r = await shared();
    await r.pass(15 * SEC);
    await r.restart();
    await r.pass(2 * SEC);
    r.console();
    await r.pass(100);
    r.raise("first");
    await r.pass(5 * SEC);
    expect(r.sent).toEqual(["first"]);
  });

  it("does not push a card again when the hub restarts while its computer is offline and the computer returns", async () => {
    const r = await shared();
    await r.pass(15 * SEC);
    r.raise("first");
    await r.pass(15 * SEC);
    r.wolf.offline = true;
    await r.restart();
    await r.pass(30 * MIN);
    r.wolf.offline = false;
    await r.pass(6 * MIN);
    expect(r.sent).toEqual(["first"]);
  });

  it("reads no more than once a sweep when nothing changes", async () => {
    const r = await shared();
    await r.pass(15 * SEC);
    r.raise("first");
    await r.pass(15 * SEC);
    const before = r.wolf.fanouts;
    await r.pass(30 * MIN);
    expect(r.wolf.fanouts - before).toBe(6);
    expect(r.sent).toEqual(["first"]);
  });

  it("answers a burst of 200 changes with two reads and one push each", async () => {
    const r = await shared(2 * SEC);
    await r.pass(15 * SEC);
    const before = r.wolf.fanouts;
    for (let i = 0; i < 200; i++) {
      r.raise(`c${i}`);
      await r.pass(25);
    }
    await r.pass(MIN);
    expect(r.wolf.fanouts - before).toBe(2);
    expect(r.sent).toHaveLength(200);
    expect(new Set(r.sent).size).toBe(200);
  });
});

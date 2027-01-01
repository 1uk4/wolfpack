import { mountView, text, tick, unmountView, location, button } from "../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { act } from "react";

const { PushSync } = await import("./push-sync.tsx");
const { SystemsProvider } = await import("../shell/systems-context.tsx");

const g = globalThis as Record<string, unknown>;
afterEach(() => {
  unmountView();
  delete g["caches"];
  delete (navigator as unknown as Record<string, unknown>)["serviceWorker"];
  delete (navigator as unknown as Record<string, unknown>)["standalone"];
  delete (document as unknown as Record<string, unknown>)["visibilityState"];
  delete (document as unknown as Record<string, unknown>)["hasFocus"];
  delete g["Notification"];
  delete g["localStorage"];
  delete (window as unknown as Record<string, unknown>)["PushManager"];
  mock.timers.reset();
});

const card = { key: "card:luna:t1:c1", kind: "card", raisedAt: "2026-12-01T10:00:00Z", headline: "Pick a name", wolf: "luna", threadId: "t1" };
const api = {
  needsYou: { list: async () => ({ items: [card], counts: {}, stale: [], next: null }) },
  push: { status: async () => ({ publicKey: "AQID", subscribed: false }), active: async () => {} },
};
const moves: string[] = [];
const mount = (hash: string, fake: unknown = api) => {
  (window as unknown as { history: unknown }).history = {
    replaceState: (_s: unknown, _t: string, url: string) => void (moves.push(url), (location.hash = url)),
  };
  return mountView(
    <SystemsProvider systems={[]} hidden={[]}>
      <PushSync />
    </SystemsProvider>,
    { hash, api: fake },
  );
};

describe("a notification's key", () => {
  it("opens the waiting item from a cold start, before the list has loaded, and drops ?need=", async () => {
    await mount(`#/?need=${encodeURIComponent(card.key)}`);
    assert.equal(location.hash, "#/threads?id=t1");
    assert.deepEqual(moves.splice(0), ["#/"]);
  });

  it("goes to Home when the item was answered already", async () => {
    await mount("#/?need=card%3Aluna%3At1%3Agone");
    assert.equal(location.hash, "#/");
  });
});

describe("the installed app in front", () => {
  it("offers again an item that was opened, answered and then raised anew", async () => {
    let record: unknown[] = [];
    let items = [card];
    g["caches"] = {
      open: async () => ({
        match: async () => new Response(JSON.stringify(record)),
        put: async (_k: string, r: Response) => void (record = await r.json()),
      }),
    };
    const sw = worker();
    Object.assign(navigator.serviceWorker, { getRegistration: async () => ({ getNotifications: async () => [] }) });
    Object.assign(navigator, { standalone: true });
    visible();
    const m = await mount("#/", { ...api, needsYou: { list: async () => ({ items, counts: {}, stale: [], next: null }) } });
    const front = () =>
      act(async () => {
        window.dispatchEvent(new window.Event("blur"));
        window.dispatchEvent(new window.Event("focus"));
        await tick();
      });
    await act(async () => {
      tapped(sw, card.key);
      await tick();
    });
    items = [];
    await front();
    items = [card];
    record = [{ tag: card.key, body: "Question: Pick a name" }];
    await front();
    assert.match(text(m.host), /A wolf is waiting: Question: Pick a name/);
  });

  it("offers a waiting item whose notification is gone, without moving, and opens it on Open", async () => {
    let record = [{ tag: card.key, body: "Question: Pick a name" }];
    g["caches"] = {
      open: async () => ({
        match: async () => new Response(JSON.stringify(record)),
        put: async (_k: string, r: Response) => void (record = await r.json()),
      }),
    };
    Object.assign(navigator, {
      standalone: true,
      serviceWorker: Object.assign(new EventTarget(), { getRegistration: async () => ({ getNotifications: async () => [] }) }),
    });
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    const m = await mount("#/");
    await act(async () => tick());
    assert.match(text(m.host), /A wolf is waiting: Question: Pick a name/);
    assert.equal(location.hash, "#/");
    await act(async () => {
      button(m.host, /^Open$/)!.dispatchEvent(new window.Event("click", { bubbles: true }));
      await tick();
    });
    assert.equal(location.hash, "#/threads?id=t1");
    assert.deepEqual(record, []);
  });
});

const visible = () => {
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  Object.defineProperty(document, "hasFocus", { value: () => true, configurable: true });
};
const empty = { needsYou: { list: async () => ({ items: [], counts: {}, stale: [], next: null }) } };
const worker = () => {
  const heard = new Set<(e: unknown) => void>();
  Object.assign(navigator, {
    serviceWorker: {
      addEventListener: (_t: string, fn: (e: unknown) => void) => heard.add(fn),
      removeEventListener: (_t: string, fn: (e: unknown) => void) => heard.delete(fn),
    },
  });
  return heard;
};
const tapped = (sw: Set<(e: unknown) => void>, key: string) => sw.forEach((fn) => fn({ data: { type: "wolfpack.open-need", key } }));

describe("an open page", () => {
  it("opens the item the worker names after a tap", async () => {
    const sw = worker();
    await mount("#/");
    await act(async () => {
      tapped(sw, card.key);
      await tick();
    });
    assert.equal(location.hash, "#/threads?id=t1");
  });

  it("gives up a tap the hub cannot answer after 30 s, or once the owner moves on", async () => {
    const sw = worker();
    const late = async (move: () => void) => {
      let answer = () => {};
      const answered = new Promise<void>((r) => (answer = r));
      const held = { ...api, needsYou: { list: async () => (await answered, api.needsYou.list()) } };
      const m = await mountView(
        <SystemsProvider systems={[]} hidden={[]}>
          <PushSync />
        </SystemsProvider>,
        { hash: "#/", api: held, settle: false },
      );
      mock.timers.enable({ apis: ["setTimeout"] });
      act(() => tapped(sw, card.key));
      act(move);
      mock.timers.reset();
      await act(async () => {
        answer();
        await tick();
      });
      assert.equal(m.queryClient.isFetching(), 0);
      const at = location.hash;
      unmountView();
      return at;
    };
    assert.equal(await late(() => mock.timers.tick(30_000)), "#/");
    assert.equal(
      await late(() => {
        location.hash = "#/work";
        window.dispatchEvent(new window.Event("hashchange"));
      }),
      "#/work",
    );
  });

  it("tells the hub it is in use once the owner touches it", async () => {
    visible();
    let beats = 0;
    await mount("#/", { ...empty, push: { ...api.push, active: async () => void beats++ } });
    window.dispatchEvent(new window.Event("pointerdown"));
    assert.equal(beats, 1);
  });

  it("re-sends the saved subscription the hub no longer holds, retrying a failed first status and a failed send", async () => {
    const endpoint = "https://push.example/a";
    const sub = {
      endpoint,
      options: { applicationServerKey: new Uint8Array([1, 2, 3]).buffer },
      toJSON: () => ({ keys: { p256dh: "P", auth: "A" } }),
    };
    g["localStorage"] = { getItem: (k: string) => (k === "wolfpack.push.endpoint" ? endpoint : null), setItem: () => {}, removeItem: () => {} };
    (window as unknown as Record<string, unknown>)["PushManager"] = {};
    g["Notification"] = { permission: "granted" };
    Object.assign(navigator, {
      serviceWorker: Object.assign(new EventTarget(), { getRegistration: async () => ({ pushManager: { getSubscription: async () => sub } }) }),
    });
    let reads = 0;
    let sends = 0;
    const push = {
      ...api.push,
      status: async () => {
        if (++reads === 1) throw Object.assign(new Error("refused"), { status: 500 });
        return { publicKey: "AQID", subscribed: false };
      },
      subscribe: async () => {
        if (++sends === 1) throw new Error("no answer");
      },
    };
    mock.timers.enable({ apis: ["setInterval"] });
    await mount("#/", { ...empty, push });
    assert.equal(sends, 0);
    const minute = () =>
      act(async () => {
        mock.timers.tick(60_000);
        await tick();
      });
    await minute();
    assert.equal(sends, 1);
    await minute();
    assert.equal(sends, 2);
  });

  it("sends again after a minute a subscription the hub timed out or rate-limited", async () => {
    const endpoint = "https://push.example/a";
    const pushSub = { endpoint, options: { applicationServerKey: new Uint8Array([1, 2, 3]).buffer }, toJSON: () => ({ keys: { p256dh: "P", auth: "A" } }) };
    g["localStorage"] = { getItem: (k: string) => (k === "wolfpack.push.endpoint" ? endpoint : null), setItem: () => {}, removeItem: () => {} };
    (window as unknown as Record<string, unknown>)["PushManager"] = {};
    g["Notification"] = { permission: "granted" };
    Object.assign(navigator, {
      serviceWorker: Object.assign(new EventTarget(), { getRegistration: async () => ({ pushManager: { getSubscription: async () => pushSub } }) }),
    });
    let sends = 0;
    const push = {
      ...api.push,
      subscribe: async () => {
        const status = [408, 429][sends++];
        if (status) throw Object.assign(new Error("later"), { status });
      },
    };
    mock.timers.enable({ apis: ["setInterval"] });
    await mount("#/", { ...empty, push });
    for (let minute = 0; minute < 2; minute++)
      await act(async () => {
        mock.timers.tick(60_000);
        await tick();
      });
    assert.equal(sends, 3);
  });

  it("does not repeat every minute a subscription the hub refused, but tries again on return to the front", async () => {
    const endpoint = "https://push.example/a";
    const pushSub = { endpoint, options: { applicationServerKey: new Uint8Array([1, 2, 3]).buffer }, toJSON: () => ({ keys: { p256dh: "P", auth: "A" } }) };
    g["localStorage"] = { getItem: (k: string) => (k === "wolfpack.push.endpoint" ? endpoint : null), setItem: () => {}, removeItem: () => {} };
    (window as unknown as Record<string, unknown>)["PushManager"] = {};
    g["Notification"] = { permission: "granted" };
    Object.assign(navigator, {
      serviceWorker: Object.assign(new EventTarget(), { getRegistration: async () => ({ pushManager: { getSubscription: async () => pushSub } }) }),
    });
    visible();
    let sends = 0;
    const push = {
      ...api.push,
      subscribe: async () => {
        sends++;
        throw Object.assign(new Error("refused"), { status: 400 });
      },
    };
    mock.timers.enable({ apis: ["setInterval"] });
    await mount("#/", { ...empty, push });
    await act(async () => {
      mock.timers.tick(60_000);
      await tick();
    });
    assert.equal(sends, 1);
    await act(async () => {
      window.dispatchEvent(new window.Event("blur"));
      window.dispatchEvent(new window.Event("focus"));
      await tick();
    });
    assert.equal(sends, 2);
  });

  it("closes answered notifications, by their data when the tag is lost, and keeps a silent wolf's", async () => {
    visible();
    const closed: string[] = [];
    const noteOf = (key: string) => ({ tag: "", data: { key }, close: () => void closed.push(key) });
    const notes = [noteOf("card:luna:t1:gone"), noteOf("card:scout:t1:c1"), noteOf(card.key)];
    g["caches"] = { open: async () => ({ match: async () => undefined, put: async () => {} }) };
    Object.assign(navigator, {
      standalone: true,
      serviceWorker: Object.assign(new EventTarget(), { getRegistration: async () => ({ getNotifications: async () => notes }) }),
    });
    await mount("#/", { ...api, needsYou: { list: async () => ({ items: [card], counts: {}, stale: ["scout"], next: null }) } });
    await act(async () => tick());
    assert.deepEqual(closed, ["card:luna:t1:gone"]);
  });
});

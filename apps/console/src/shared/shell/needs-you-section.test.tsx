import { button, mountView, text, tick, unmountView } from "../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { act } from "react";
import { V1ClientError } from "@wolfpack/client/browser";

const { NeedsYouSection } = await import("./needs-you-section.tsx");
const { NeedsYouNotify } = await import("./needs-you-notify.tsx");
const { DesktopNoticeClicks } = await import("./desktop-notice-click.tsx");
const { SystemsProvider } = await import("./systems-context.tsx");
const { PushSync } = await import("../push/push-sync.tsx");
const { memoryKeyValue } = await import("../query/persist.ts");
const { workLinks } = await import("../../systems/work/links.ts");

afterEach(() => {
  unmountView();
  delete (globalThis as Record<string, unknown>).Notification;
  delete (document as unknown as Record<string, unknown>).visibilityState;
  delete (document as unknown as Record<string, unknown>).hasFocus;
  delete (window as unknown as Record<string, unknown>).wolfpack;
  delete (navigator as unknown as Record<string, unknown>).locks;
});

const card = {
  key: "card:luna:t1:c1",
  kind: "card",
  raisedAt: "2026-12-01T10:00:00Z",
  headline: "Pick a name",
  wolf: "luna",
  threadId: "t1",
  threadTitle: "Naming",
  callId: "c1",
  card: { tool: "ask", fields: [{ id: "q", kind: "text", label: "Secret question text" }] },
};
const approval = {
  key: "approval:r1",
  kind: "approval",
  raisedAt: "2026-12-01T11:00:00Z",
  headline: "graduate approval: work-wolfpack-AAAAAAA",
  requestId: "r1",
  workId: "work-wolfpack-AAAAAAA",
  approvalKind: "graduate",
};
const archiveApproval = {
  key: "approval:r2",
  kind: "approval",
  raisedAt: "2026-12-01T11:30:00Z",
  headline: "archive approval: Retire the old relay",
  requestId: "r2",
  workId: "work-wolfpack-BBBBBBB",
  approvalKind: "archive",
  title: "Retire the old relay",
};
const answer = (items: unknown[], stale: string[] = []) => ({
  items,
  counts: { total: items.length, card: 1, approval: items.length - 1, conflict: 0 },
  stale,
  next: null,
});
const threadSystem = { id: "thread", required: true, links: { item: (id: string) => `#/threads?id=${id}` } };
const workSystem = { id: "work", required: false, links: workLinks };

function fakeApi(first: unknown) {
  const state = { answer: first, approved: [] as unknown[] };
  const api = {
    needsYou: { list: async () => state.answer },
    work: {
      approveRequest: async (a: unknown) => {
        state.approved.push(a);
        return {};
      },
      rejectRequest: async () => ({}),
    },
  };
  return { api, state };
}
const section = (systems: unknown[], hidden: string[] = []) => (
  <SystemsProvider systems={systems as never} hidden={hidden as never}>
    <NeedsYouSection />
    <NeedsYouNotify />
  </SystemsProvider>
);

/** A browser Notification the test drives: `made` holds every notification shown, `asked` counts permission requests. */
function fakeNotification(permission: string) {
  const made: Array<{ title: string; body: string | undefined }> = [];
  const shown: Array<{ onclick: (() => void) | null }> = [];
  const state = { asked: 0 };
  class N {
    static permission = permission;
    static requestPermission = async () => {
      state.asked++;
      return "granted";
    };
    onclick: (() => void) | null = null;
    constructor(title: string, o?: { body?: string }) {
      made.push({ title, body: o?.body });
      shown.push(this);
    }
  }
  (globalThis as Record<string, unknown>).Notification = N;
  return { made, shown, state };
}
/** Web Locks shared by all tabs; `asked` records each name requested. A shared request joins shared holders only. */
function sharedLocks() {
  const held: Array<{ name: string; mode: string }> = [];
  const asked: string[] = [];
  const locks = {
    request: async (name: string, o: { ifAvailable?: boolean; mode?: "shared" }, cb: (lock: object | null) => Promise<void>) => {
      asked.push(name);
      await Promise.resolve();
      const mode = o.mode ?? "exclusive";
      const blocked = () => held.some((l) => l.name === name && (mode === "exclusive" || l.mode === "exclusive"));
      if (o.ifAvailable && blocked()) return cb(null);
      while (blocked()) await tick(5, { settle: false });
      const lock = { name, mode };
      held.push(lock);
      try {
        await cb(lock);
      } finally {
        held.splice(held.indexOf(lock), 1);
      }
    },
    query: async () => ({ held: [...held] }),
  };
  Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
  const watching = () => held.filter((l) => l.name === "wolfpack-watching").length;
  const watchedTabElsewhere = () => void locks.request("wolfpack-watching", { mode: "shared" }, () => new Promise<void>(() => {}));
  const claimedElsewhere = (key: string) => void locks.request(`wolfpack-notify:${key}`, {}, () => new Promise<void>(() => {}));
  return { locks, asked, watching, watchedTabElsewhere, claimedElsewhere };
}
const page = (visibility: "visible" | "hidden", focused = visibility === "visible") => {
  Object.defineProperty(document, "visibilityState", { value: visibility, configurable: true });
  Object.defineProperty(document, "hasFocus", { value: () => focused, configurable: true });
};

describe("needs-you section", () => {
  it("shows one count row linking to the Work needs-you list, with no rows or buttons", async () => {
    const m = await mountView(section([threadSystem, workSystem]), { hash: "#/", api: fakeApi(answer([card, approval])).api });
    await act(async () => {
      await tick();
    });
    assert.equal(text(m.host.querySelector("[data-testid=needs-you-count]")!), "2");
    assert.equal(m.host.querySelector("[data-testid=needs-you-section]")!.getAttribute("href"), "#/work?tab=approvals");
    assert.equal(document.body.querySelectorAll("li, button").length, 0);
  });
});

const handOff = {
  ...card,
  key: "card:luna:t2:c2",
  threadId: "t2",
  threadTitle: "Home",
  callId: "c2",
  card: { tool: "thread_open", fields: [{ id: "confirm", kind: "confirm", label: "Hand off?" }], meta: { row: "handoff", title: "Tidy up" } },
};

describe("needs-you notifications", () => {
  /** Mounts the notifier on an empty list; `arrive` makes the list change. */
  async function mounted(view = section([threadSystem, workSystem])) {
    const f = fakeApi(answer([]));
    const m = await mountView(view, { hash: "#/", api: f.api });
    const arrive = async (items: unknown[]) => {
      f.state.answer = answer(items);
      await act(async () => {
        m.hub.emit("needs-you", "needs-you.changed");
        await tick(400);
      });
    };
    return { arrive };
  }

  interface HubPush {
    lastError?: string;
    refuses?: string;
  }
  interface PushPage {
    tabs: ReturnType<typeof sharedLocks>;
    saved: Map<string, string>;
    drop(): void;
    arrive(items: unknown[], stale?: string[]): Promise<void>;
    reread(): Promise<void>;
    shown(): number;
  }

  async function withPush(status: HubPush, steps: (p: PushPage) => Promise<void> = (p) => p.arrive([card])) {
    const n = fakeNotification("granted");
    const tabs = sharedLocks();
    page("hidden");
    const endpoint = "https://push.example/a";
    const saved = new Map([["wolfpack.push.endpoint", endpoint]]);
    let sub: object | null = { endpoint, options: { applicationServerKey: new Uint8Array([1, 2, 3]).buffer } };
    const g = globalThis as Record<string, unknown>;
    g.localStorage = { getItem: (k: string) => saved.get(k) ?? null, setItem: () => {}, removeItem: () => {} };
    (window as unknown as Record<string, unknown>).PushManager = {};
    Object.assign(navigator, {
      serviceWorker: Object.assign(new EventTarget(), { getRegistration: async () => ({ pushManager: { getSubscription: async () => sub } }) }),
    });
    mock.timers.enable({ apis: ["setInterval"] });
    try {
      const f = fakeApi(answer([]));
      const read = async () => {
        if (status.refuses) throw new V1ClientError(status.refuses as never, "no");
        return { publicKey: "AQID", subscribed: true, ...(status.lastError ? { lastError: status.lastError } : {}) };
      };
      const m = await mountView(
        <>
          {section([threadSystem, workSystem])}
          <SystemsProvider systems={[]} hidden={[]}>
            <PushSync />
          </SystemsProvider>
        </>,
        { hash: "#/", api: { ...f.api, push: { status: read } } },
      );
      const settle = (change: () => void, ms = 100) =>
        act(async () => {
          change();
          await tick(ms);
        });
      await settle(() => {});
      await steps({
        tabs,
        saved,
        drop: () => (sub = null),
        arrive: (items, stale) => {
          f.state.answer = answer(items, stale);
          return settle(() => m.hub.emit("needs-you", "needs-you.changed"), 400);
        },
        reread: () => settle(() => mock.timers.tick(60_000), 400),
        shown: () => n.made.length,
      });
      return n.made.length;
    } finally {
      unmountView();
      mock.timers.reset();
      delete g.localStorage;
      delete (window as unknown as Record<string, unknown>).PushManager;
      delete (navigator as unknown as Record<string, unknown>).serviceWorker;
    }
  }
  const stored = () => window.dispatchEvent(Object.assign(new window.Event("storage"), { key: "wolfpack.push.endpoint" }));
  const raised = (minutesAgo: number, over: object = {}) => ({ ...card, raisedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(), ...over });
  const REFUSED = "the push service answered 403";
  const thenFails = (status: HubPush, items: unknown[]) => async (p: PushPage) => {
    await p.arrive(items);
    status.lastError = REFUSED;
    await p.reread();
  };

  it("leaves a browser with push on to the hub's push", async () => {
    assert.equal(await withPush({}), 0);
  });

  it("speaks when the last push did not arrive", async () => {
    assert.equal(await withPush({ lastError: REFUSED }), 1);
  });

  it("shows nothing for a failing push while another tab is watched", async () => {
    const shown = await withPush({ lastError: REFUSED }, async (p) => {
      p.tabs.watchedTabElsewhere();
      await p.arrive([card]);
    });
    assert.equal(shown, 0);
  });

  it("announces what it left to push once a later push does not arrive", async () => {
    const status: HubPush = {};
    assert.equal(await withPush(status, thenFails(status, [raised(1)])), 1);
  });

  it("announces of the kept items only those raised in the last 30 minutes, a fast wolf clock counting as recent", async () => {
    const status: HubPush = {};
    const ahead = raised(-10, { key: "card:luna:t2:c2" });
    assert.equal(await withPush(status, thenFails(status, [raised(31), ahead])), 1);
  });

  it("keeps an item whose wolf is stale for one read", async () => {
    const status: HubPush = {};
    const shown = await withPush(status, async (p) => {
      const item = raised(1);
      await p.arrive([item]);
      await p.arrive([], ["luna"]);
      await thenFails(status, [item])(p);
    });
    assert.equal(shown, 1);
  });

  it("stays quiet through failed status reads for 5 minutes, then speaks", async () => {
    const status: HubPush = {};
    const real = globalThis.setTimeout;
    let expire: (() => void) | undefined;
    mock.method(globalThis, "setTimeout", (fn: () => void, ms?: number) => (ms === 300_000 ? void (expire = fn) : real(fn, ms)));
    try {
      const shown = await withPush(status, async (p) => {
        status.refuses = "internal";
        await p.reread();
        await p.arrive([raised(1)]);
        assert.equal(p.shown(), 0);
        await act(async () => {
          expire?.();
          await tick(100);
        });
      });
      assert.equal(shown, 1);
    } finally {
      mock.restoreAll();
    }
  });

  it("speaks at once when the hub says push is unavailable", async () => {
    const status: HubPush = {};
    const shown = await withPush(status, async (p) => {
      status.refuses = "not_configured";
      await p.reread();
      await p.arrive([card]);
    });
    assert.equal(shown, 1);
  });

  it("speaks again after another tab turns push off", async () => {
    const shown = await withPush({}, async (p) => {
      await act(async () => {
        p.saved.clear();
        stored();
        await tick(100);
      });
      await p.arrive([card]);
    });
    assert.equal(shown, 1);
  });

  it("speaks again after the browser drops the subscription", async () => {
    const shown = await withPush({}, async (p) => {
      p.drop();
      await p.reread();
      await p.arrive([card]);
    });
    assert.equal(shown, 1);
  });

  it("stays quiet in a tab that loses the claim to another tab", async () => {
    const n = fakeNotification("granted");
    const tabs = sharedLocks();
    tabs.claimedElsewhere(card.key);
    tabs.asked.length = 0;
    page("hidden");
    const m = await mounted();
    await m.arrive([card]);
    assert.deepEqual(tabs.asked, ["wolfpack-notify:card:luna:t1:c1"]);
    assert.deepEqual(n.made, []);
  });

  it("a watched tab claims the item and shows nothing, so no other tab shows it", async () => {
    const n = fakeNotification("granted");
    const { asked } = sharedLocks();
    page("visible");
    const m = await mounted();
    await m.arrive([card]);
    assert.deepEqual(asked, ["wolfpack-watching", "wolfpack-notify:card:luna:t1:c1"]);
    assert.deepEqual(n.made, []);
  });

  it("stays quiet in a hidden tab that judges an item before the watched tab does", async () => {
    const n = fakeNotification("granted");
    const tabs = sharedLocks();
    tabs.watchedTabElsewhere();
    page("hidden");
    const m = await mounted();
    await m.arrive([card]);
    assert.deepEqual(n.made, []);
  });

  it("shows one notification for two tabs nobody watches", async () => {
    const n = fakeNotification("granted");
    sharedLocks();
    page("hidden");
    const both = (
      <SystemsProvider systems={[threadSystem, workSystem] as never} hidden={[]}>
        <NeedsYouNotify />
        <NeedsYouNotify />
      </SystemsProvider>
    );
    const m = await mounted(both);
    await m.arrive([card]);
    assert.equal(n.made.length, 1);
  });

  it("stops silencing tabs when the watched tab is left, and then notifies once", async () => {
    const n = fakeNotification("granted");
    const tabs = sharedLocks();
    page("visible");
    const m = await mounted();
    assert.equal(tabs.watching(), 1);
    for (const focused of [false, true, false]) {
      page("visible", focused);
      window.dispatchEvent(new window.Event(focused ? "focus" : "blur"));
    }
    await tick();
    assert.equal(tabs.watching(), 0);
    await m.arrive([card]);
    assert.equal(n.made.length, 1);
    page("visible");
    window.dispatchEvent(new window.Event("focus"));
    await tick();
    unmountView();
    await tick();
    assert.equal(tabs.watching(), 0);
  });

  it("counts a tab as watched while focus is in its own iframe, and notices when it then leaves without a blur", async () => {
    fakeNotification("granted");
    const tabs = sharedLocks();
    page("visible");
    await mounted();
    window.dispatchEvent(new window.Event("blur"));
    await tick();
    assert.equal(tabs.watching(), 1);
    page("visible", false);
    await tick(1200, { settle: false });
    assert.equal(tabs.watching(), 0);
  });

  it("is not silenced by its own lock when an item arrives right after it was left without a blur", async () => {
    const n = fakeNotification("granted");
    const tabs = sharedLocks();
    page("visible");
    const m = await mounted();
    page("visible", false);
    assert.equal(tabs.watching(), 1);
    await m.arrive([card]);
    assert.equal(n.made.length, 1);
  });

  it("notifies when the lock query fails", async () => {
    const n = fakeNotification("granted");
    const tabs = sharedLocks();
    tabs.watchedTabElsewhere();
    tabs.locks.query = async () => {
      throw new Error("no");
    };
    page("hidden");
    const m = await mounted();
    await m.arrive([card]);
    assert.equal(n.made.length, 1);
  });

  it("a click on a browser notification opens the card's thread, or the loop", async () => {
    const n = fakeNotification("granted");
    page("hidden");
    (window as unknown as { focus: () => void }).focus = () => {};
    const m = await mounted();
    const loop = { key: "loop:work-wolfpack-AAAAAAA", kind: "loop", raisedAt: card.raisedAt, headline: "Pick a date", workId: "work-wolfpack-AAAAAAA" };
    await m.arrive([card, loop]);
    n.shown[0]!.onclick!();
    assert.equal(window.location.hash, "#/threads?id=t1");
    n.shown[1]!.onclick!();
    assert.equal(window.location.hash, "#/loops");
  });

  it("does not announce what was raised while the page was away when the stored copy is restored before the hub answers", async () => {
    const n = fakeNotification("granted");
    page("hidden");
    const storage = memoryKeyValue();
    const before = await mountView(section([threadSystem, workSystem]), { hash: "#/", api: fakeApi(answer([])).api, storage });
    // Read again once the device copy is being saved, so the copy holds the list.
    await act(async () => {
      before.hub.emit("needs-you", "needs-you.changed");
      await tick(100);
    });
    unmountView();
    const f = fakeApi(answer([card]));
    const list = f.api.needsYou.list;
    f.api.needsYou.list = async () => (await tick(100, { settle: false }), list());
    const m = await mountView(section([threadSystem, workSystem]), { hash: "#/", api: f.api, storage });
    await act(async () => {
      await tick(150);
    });
    assert.equal(n.made.length, 0);
    f.state.answer = answer([card, handOff]);
    await act(async () => {
      m.hub.emit("needs-you", "needs-you.changed");
      await tick(400);
    });
    assert.deepEqual(
      n.made.map((x) => x.title),
      ["luna \u00b7 Home"],
    );
  });

  it("notifies each new question, hand-off and approval as 'Kind: content' under wolf and thread", async () => {
    const n = fakeNotification("granted");
    page("visible", false);
    const m = await mounted();
    await m.arrive([card, handOff, archiveApproval]);
    await m.arrive([card, handOff, archiveApproval]);
    assert.deepEqual(n.made, [
      { title: "luna \u00b7 Naming", body: "Question: Secret question text" },
      { title: "luna \u00b7 Home", body: 'Confirm: hand off "Tidy up" to its own thread' },
      { title: "Wolfpack", body: 'Approve: archive "Retire the old relay"' },
    ]);
  });

  it("stays quiet while the page is visible and focused", async () => {
    const n = fakeNotification("granted");
    page("visible");
    const m = await mounted();
    await m.arrive([card]);
    assert.deepEqual(n.made, []);
  });

  it("hands the desktop bridge the text and an address its main process accepts, and a click opens the item", async () => {
    const n = fakeNotification("granted");
    page("hidden");
    const sent: unknown[] = [];
    const clicks: Array<(href: string) => void> = [];
    (window as unknown as Record<string, unknown>).wolfpack = {
      notify: (x: unknown) => sent.push(x),
      onNavigate: (cb: (href: string) => void) => {
        clicks.push(cb);
        return () => {};
      },
    };
    const f = fakeApi(answer([]));
    const m = await mountView(
      <>
        {section([threadSystem, workSystem])}
        <DesktopNoticeClicks />
      </>,
      { hash: "#/", api: f.api },
    );
    f.state.answer = answer([card]);
    await act(async () => {
      m.hub.emit("needs-you", "needs-you.changed");
      await tick(400);
    });
    assert.deepEqual(sent, [{ key: "card:luna:t1:c1", title: "luna \u00b7 Naming", body: "Question: Secret question text", href: "/#/threads?id=t1" }]);
    assert.deepEqual(n.made, []);
    assert.equal(clicks.length, 1);
    act(() => clicks[0]!("/#/threads?id=t1"));
    assert.equal(window.location.hash, "#/threads?id=t1");
  });
});

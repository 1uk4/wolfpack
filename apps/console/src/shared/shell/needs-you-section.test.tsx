import { button, mountView, text, tick, unmountView } from "../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";

const { NeedsYouSection } = await import("./needs-you-section.tsx");
const { NeedsYouNotify } = await import("./needs-you-notify.tsx");
const { DesktopNoticeClicks } = await import("./desktop-notice-click.tsx");
const { SystemsProvider } = await import("./systems-context.tsx");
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
/** Web Locks shared with other tabs: `taken` says another tab holds every lock; `asked` records each name requested. */
function fakeLocks(taken: boolean) {
  const asked: string[] = [];
  const request = async (name: string, _o: unknown, cb: (lock: object | null) => Promise<void>) => {
    asked.push(name);
    return cb(taken ? null : {});
  };
  Object.defineProperty(navigator, "locks", { value: { request }, configurable: true });
  return asked;
}
function sharedLocks() {
  const held: Array<{ name: string }> = [];
  const locks = {
    request: async (name: string, o: { ifAvailable?: boolean }, cb: (lock: object | null) => Promise<void>) => {
      await Promise.resolve();
      if (o.ifAvailable && held.some((l) => l.name === name)) return cb(null);
      const lock = { name };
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
  const watchedTabElsewhere = () => void locks.request("wolfpack-watching", {}, () => new Promise<void>(() => {}));
  return { locks, watching, watchedTabElsewhere };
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

  it("stays quiet in a tab that loses the claim to another tab", async () => {
    const n = fakeNotification("granted");
    const asked = fakeLocks(true);
    page("hidden");
    const m = await mounted();
    await m.arrive([card]);
    assert.deepEqual(asked, ["wolfpack-notify:card:luna:t1:c1"]);
    assert.deepEqual(n.made, []);
  });

  it("a watched tab claims the item and shows nothing, so no other tab shows it", async () => {
    const n = fakeNotification("granted");
    const asked = fakeLocks(false);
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

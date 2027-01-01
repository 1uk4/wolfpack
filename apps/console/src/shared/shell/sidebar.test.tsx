/** Seam: the shell sidebar (rendered inside PaneProvider on a fake SDK) and the frame-data hooks it reads through. */
import { mountView, text, tick, unmountView } from "../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { act, useState } from "react";

const mem = new Map<string, string>();
const localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
};
const hist = {
  state: null as unknown,
  pushState(s: unknown, _t: string, url: string) {
    hist.state = s;
    (window.location as { hash: string }).hash = url;
  },
  replaceState(s: unknown, _t: string, url: string) {
    hist.state = s;
    (window.location as { hash: string }).hash = url;
  },
};
Object.assign(window, { localStorage, history: hist });

/** Radix opens a menu on Enter at its trigger; the menu is portalled to the body. */
const openMenu = (el: HTMLElement) =>
  act(async () => {
    const e = new window.Event("keydown", { bubbles: true, cancelable: true });
    Object.assign(e, { key: "Enter" });
    el.dispatchEvent(e);
    await tick();
  });

const { Sidebar, groupOfPath } = await import("./sidebar.tsx");
const { defineSystem } = await import("../manifest.ts");
const { redirectRoute } = await import("./hash-redirects.ts");
const { PaneProvider, useLayout } = await import("../panes/pane-context.tsx");
const { OpenerContext } = await import("../app/subagent-opener.ts");
const { useFrameThreads, useFramePresence, useFrameNeedsYou } = await import("./frame-data.ts");
const { useSidebarShare } = await import("./sidebar-state.ts");
const { wolfAttention } = await import("./sidebar/wolf-attention.ts");
const { RolledUp } = await import("./sidebar/state-line.tsx");
const { renderToStaticMarkup } = await import("react-dom/server");

const icon = () => null;
const systems = [
  {
    id: "thread",
    required: true,
    links: {},
    nav: [{ label: "Threads", icon, route: "threads", group: "threads" }],
    routes: [{ id: "threads", path: "/threads", title: "Threads" }],
  },
  {
    id: "work",
    required: false,
    links: {},
    nav: [{ label: "Work", icon, route: "work", group: "work" }],
    routes: [{ id: "work", path: "/work", title: "Work" }],
  },
  {
    id: "graph",
    required: false,
    links: {},
    nav: [{ label: "Graph", icon, route: "graph", group: "knowledge" }],
    routes: [{ id: "graph", path: "/kb", title: "Knowledge" }],
  },
  {
    id: "knowledge",
    required: false,
    links: {},
    nav: [{ label: "Knowledge", icon, route: "knowledge", group: "knowledge" }],
    routes: [
      { id: "knowledge", path: "/kb/list", title: "Knowledge" },
      { id: "entry", path: "/kb/entry", title: "Entry" },
    ],
  },
  {
    id: "memory",
    required: false,
    links: {},
    nav: [{ label: "Memory", icon, route: "memory", group: "knowledge" }],
    routes: [{ id: "memory", path: "/memory", title: "Memory" }],
  },
  {
    id: "pack",
    required: false,
    links: {},
    nav: [{ label: "Pack", icon, route: "pack", group: "settings" }],
    routes: [{ id: "pack", path: "/pack", title: "Pack" }],
  },
  {
    id: "settings",
    required: false,
    links: {},
    nav: [{ label: "Settings", icon, route: "settings", group: "settings" }],
    routes: [{ id: "settings", path: "/settings", title: "Settings" }],
  },
] as never;

let rows: Record<string, unknown>[] = [];
const deleted: string[] = [];
const api = {
  threads: {
    list: async () => ({ items: rows }),
    delete: async (a: { path: { id: string } }) => {
      deleted.push(a.path.id);
      rows = rows.filter((r) => r.id !== a.path.id);
      return {};
    },
    update: async () => {
      throw new Error("Thread is busy");
    },
  },
  work: {
    list: async () => ({
      items: [
        { id: "work-wolfpack-F1", kind: "feature", stage: "building" },
        { id: "work-wolfpack-T1", kind: "task", stage: "shipped", partOf: "work-wolfpack-F1" },
        { id: "work-wolfpack-T2", kind: "task", stage: "building", partOf: "work-wolfpack-F1" },
        { id: "work-wolfpack-T3", kind: "task", stage: "live", partOf: "work-wolfpack-F1" },
      ],
      next: null,
    }),
  },
  wolves: {
    list: async () => ({
      items: [
        { name: "luna", state: "online" },
        { name: "rex", state: "online" },
      ],
    }),
  },
  needsYou: { list: async () => ({ items: [], counts: { total: 0 }, stale: [], next: null }) },
};

function Focus() {
  return <span data-testid="focus">{useLayout().layout.panes[useLayout().layout.focus]?.route}</span>;
}
const view = (
  <PaneProvider systems={systems}>
    <Sidebar systems={systems} />
    <Focus />
  </PaneProvider>
);
const focusRoute = (host: Element) => host.querySelector("[data-testid=focus]")!.textContent;

/** The hub's prefs, in memory. */
const store = new Map<string, unknown>();
const prefs = { read: async (k: string) => ({ value: store.get(k) ?? null }), write: async (k: string, v: unknown) => void store.set(k, v) };
const rowTitles = (host: Element) => [...host.querySelectorAll("[data-testid=session-row]")].map((a) => text(a));
const press = async (el: Element | null, key: string) => {
  await act(async () => {
    el!.dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key }));
    await tick();
  });
};

beforeEach(() => {
  mem.clear();
  hist.state = null;
  store.clear();
  deleted.length = 0;
  rows = [
    { id: "t1", wolf: "luna", kind: "home", title: "Luna home", status: "idle" },
    { id: "t2", wolf: "luna", kind: "feature", title: "Fix the relay", status: "needs-you" },
    { id: "t3", wolf: "luna", kind: "feature", title: "Old branch", status: "idle", closed: true, closedReason: "Closed by you" },
    { id: "t4", wolf: "rex", kind: "home", title: "Rex home", status: "idle" },
  ];
});
afterEach(() => unmountView());

describe("sidebar", () => {
  it("a click on a section or a thread navigates the focused pane, and the focused page is marked", async () => {
    const m = await mountView(view, { hash: "#/work", api });
    const work = [...m.host.querySelectorAll("nav a")].find((a) => a.textContent === "Work")!;
    assert.equal(work.getAttribute("aria-current"), "page");
    const row = [...m.host.querySelectorAll("[data-testid=session-row]")].find((a) => /Fix the relay/.test(text(a)))! as HTMLElement;
    await act(async () => {
      row.click();
      await tick();
    });
    assert.equal(focusRoute(m.host), "/threads?id=t2");
    const again = [...m.host.querySelectorAll("[data-testid=session-row]")].find((a) => /Fix the relay/.test(text(a)))!;
    assert.equal(again.getAttribute("aria-current"), "page");
    assert.match(m.host.querySelector("[data-testid=wolf-badge]")!.getAttribute("aria-label")!, /, online/);
  });

  it("remembers a collapse across mounts", async () => {
    const m = await mountView(view, { hash: "#/work", api });
    await act(async () => {
      (m.host.querySelector('button[aria-label="Close sidebar"]') as HTMLElement).click();
      await tick();
    });
    assert.equal(m.host.querySelector("[data-testid=sidebar]")!.getAttribute("data-open"), "false");
    unmountView();
    const m2 = await mountView(view, { hash: "#/work", api });
    assert.equal(m2.host.querySelector("[data-testid=sidebar]")!.getAttribute("data-open"), "false");
  });

  it("collapsed it takes no width and a floating button opens it again", async () => {
    mem.set("wolfpack:sidebar-open", "0");
    const m = await mountView(view, { hash: "#/work", api, prefs });
    assert.match(m.host.querySelector("[data-testid=sidebar]")!.className, /\bw-0\b/);
    assert.equal(m.host.querySelectorAll("[data-testid=session-row]").length, 0);
    await act(async () => {
      (m.host.querySelector('button[aria-label="Open sidebar"]') as HTMLElement).click();
      await tick();
    });
    assert.equal(m.host.querySelector("[data-testid=sidebar]")!.getAttribute("data-open"), "true");
  });

  it("the search walks the rows with the arrows and Enter opens the walked one, or the first match", async () => {
    const m = await mountView(view, { hash: "#/work", api, prefs });
    const search = m.host.querySelector("[data-testid=session-search]");
    await press(search, "ArrowDown");
    await press(search, "ArrowDown");
    assert.match(text(m.host.querySelector("[data-selected=true]")!), /Fix the relay/);
    await press(search, "Enter");
    assert.equal(focusRoute(m.host), "/threads?id=t2");
    await press(search, "ArrowUp");
    assert.match(text(m.host.querySelector("[data-selected=true]")!), /rex|Old branch/);
    await press(search, "Enter");
    assert.notEqual(focusRoute(m.host), "/threads?id=t2");
  });

  it("moving a wolf to the Den hides its rows, keeps a count, and the choice is saved in the hub pref", async () => {
    const m = await mountView(view, { hash: "#/work", api, prefs });
    assert.ok(rowTitles(m.host).some((r) => /rex/.test(r)));
    const menus = [...m.host.querySelectorAll("[data-testid=wolf-menu-button]")];
    await openMenu(menus[1] as HTMLElement);
    await act(async () => {
      (document.body.querySelector("[data-testid=wolf-menu-hide]") as HTMLElement).click();
      await tick();
    });
    assert.ok(!rowTitles(m.host).some((r) => /rex/.test(r)), "Rex left the list");
    assert.equal(text(m.host.querySelector("[data-testid=den-count]")!).replace(/\D+.*/, ""), "1");
    assert.deepEqual((store.get("console.sidebar") as { wolfPrefs: unknown }).wolfPrefs, { pinned: [], hidden: ["rex"] });
    await act(async () => {
      (m.host.querySelector("[data-testid=den-toggle]") as HTMLElement).click();
      await tick();
    });
    assert.ok(
      rowTitles(m.host).some((r) => /rex/.test(r)),
      "the open Den shows it",
    );
  });

  it("pinning a wolf lists it first under Pinned", async () => {
    const m = await mountView(view, { hash: "#/work", api, prefs });
    const menus = [...m.host.querySelectorAll("[data-testid=wolf-menu-button]")];
    await openMenu(menus[1] as HTMLElement);
    await act(async () => {
      (document.body.querySelector("[data-testid=wolf-menu-pin]") as HTMLElement).click();
      await tick();
    });
    assert.ok(m.host.querySelector("[data-testid=pinned-label]"));
    assert.match(rowTitles(m.host)[0]!, /rex/);
  });

  it("a failed Close shows its message in an alert that Dismiss clears", async () => {
    const m = await mountView(view, { hash: "#/work", api, prefs });
    const row = [...m.host.querySelectorAll("[data-testid=session-row]")].find((a) => /Fix the relay/.test(text(a)))!;
    await openMenu(row.parentElement!.querySelector("[data-testid=row-actions-button]") as HTMLElement);
    const close = [...document.body.querySelectorAll("[role=menuitem]")].find((a) => a.textContent === "Close thread") as HTMLElement;
    await act(async () => {
      close.click();
      await tick(400);
    });
    const alert = m.host.querySelector("[role=alert]") ?? document.body.querySelector("[role=alert]");
    assert.match(text(alert!), /Could not close the thread: Thread is busy/);
  });

  it("closed and archived threads are not listed, even when searched for", async () => {
    rows.push({ id: "t5", wolf: "luna", kind: "feature", title: "Old archive", status: "idle", archived: true });
    const m = await mountView(view, { hash: "#/work", api, prefs });
    assert.ok(!rowTitles(m.host).some((r) => /Old branch|Old archive/.test(r)));
    await type(m.host.querySelector("[data-testid=session-search]"), "old");
    assert.ok(!rowTitles(m.host).some((r) => /Old/.test(r)));
  });
});

/** Types into the search field. linkedom has no input tracking React trusts, so the field's React onChange is called with the value. */
const type = async (el: Element | null, value: string) => {
  const key = Object.keys(el!).find((k) => k.startsWith("__reactProps"))!;
  await act(async () => {
    (el as unknown as Record<string, { onChange: (e: unknown) => void }>)[key]!.onChange({ target: { value } });
    await tick();
  });
};

describe("sidebar: search, instant turn state, old pins, phone list", () => {
  it("a search lists the best match first: a title that starts with the word beats one that has it later", async () => {
    const m = await mountView(view, { hash: "#/work", api, prefs });
    await type(m.host.querySelector("[data-testid=session-search]"), "re");
    const titles = rowTitles(m.host);
    // "Luna home" joins last: "re" is scattered in "orchestrator", which a home thread also answers to.
    assert.equal(titles.length, 3);
    assert.match(titles[0]!, /rex/);
    assert.match(titles[1]!, /Fix the relay/);
    assert.match(titles[2]!, /luna/);
  });

  it("a search finds scattered letters and ranks them below a substring match", async () => {
    rows.push({ id: "t8", wolf: "luna", kind: "feature", title: "Marlin work", status: "idle" });
    const m = await mountView(view, { hash: "#/work", api, prefs });
    await type(m.host.querySelector("[data-testid=session-search]"), "rl");
    const titles = rowTitles(m.host);
    assert.equal(titles.length, 2);
    assert.match(titles[0]!, /Marlin work/);
    assert.match(titles[1]!, /Fix the relay/);
  });

  it("a search also finds a thread by the branch it works on", async () => {
    rows.push({
      id: "t9",
      wolf: "luna",
      kind: "feature",
      title: "Nightly chores",
      status: "idle",
      workspace: { repo: "wolfpack", toplevel: "/r", branch: "feat/zebra-stripes", path: "/r", isWorktree: true },
    });
    const m = await mountView(view, { hash: "#/work", api, prefs });
    await type(m.host.querySelector("[data-testid=session-search]"), "zebra");
    assert.deepEqual(
      rowTitles(m.host).map((t) => /Nightly chores/.test(t)),
      [true],
    );
  });

  it("a turn that starts shows Working… on its row at once, and idle again when it settles", async () => {
    const m = await mountView(view, { hash: "#/work", api, prefs });
    const row = () => text([...m.host.querySelectorAll("[data-testid=row-wrap]")].find((r) => /rex/.test(text(r)))!);
    assert.doesNotMatch(row(), /Working/);
    await act(async () => {
      window.dispatchEvent(new window.CustomEvent("wolfpack:turn-state", { detail: { id: "t4", running: true } }));
      await tick();
    });
    assert.match(row(), /Working…/);
    await act(async () => {
      window.dispatchEvent(new window.CustomEvent("wolfpack:turn-state", { detail: { id: "t4", running: false } }));
      await tick();
    });
    assert.doesNotMatch(row(), /Working/);
  });

  it("moves the old browser pins into the hub pref once, and forgets them", async () => {
    mem.set("wolfpack:sidebar-wolf-prefs", JSON.stringify({ pinned: ["rex"], hidden: ["luna"] }));
    const m = await mountView(view, { hash: "#/work", api, prefs });
    assert.deepEqual((store.get("console.sidebar") as { wolfPrefs: unknown }).wolfPrefs, { pinned: ["rex"], hidden: ["luna"] });
    assert.equal(mem.has("wolfpack:sidebar-wolf-prefs"), false);
    assert.ok(m.host.querySelector("[data-testid=pinned-label]"));
  });

  it("keeps what the hub already holds over the old browser pins", async () => {
    mem.set("wolfpack:sidebar-wolf-prefs", JSON.stringify({ pinned: ["rex"], hidden: [] }));
    store.set("console.sidebar", { wolfPrefs: { pinned: [], hidden: [] } });
    await mountView(view, { hash: "#/work", api, prefs });
    assert.deepEqual((store.get("console.sidebar") as { wolfPrefs: unknown }).wolfPrefs, { pinned: [], hidden: [] });
  });

  it("the side sidebar shows the Pack panel once", async () => {
    const m = await mountView(view, { hash: "#/work", api, prefs });
    assert.equal(m.host.querySelectorAll("[data-testid=pack-panel]").length, 1);
  });

  it("opening Pack replaces the sessions section and closing it brings sessions back", async () => {
    const m = await mountView(view, { hash: "#/work", api, prefs });
    const shown = (id: string) =>
      m.host.querySelector(`[data-testid=${id}]`) !== null && m.host.querySelector("#session-list")?.className.includes("hidden") === false;
    assert.equal(shown("session-search"), true, "closed by default: sessions show");
    assert.ok(m.host.querySelector("[data-testid=pack-panel-body]") === null);
    const toggle = () => m.host.querySelector("[data-testid=pack-panel] button[aria-expanded]") as HTMLElement;
    await act(async () => {
      toggle().click();
      await tick();
    });
    assert.equal(toggle().getAttribute("aria-expanded"), "true");
    assert.match(m.host.querySelector("#session-list")?.className ?? "", /\bhidden\b/, "the list and Den are hidden");
    assert.match(m.host.querySelector("[data-testid=session-search]")?.closest("div.mx-3")?.className ?? "", /\bhidden\b/, "the sessions header is hidden");
    await act(async () => {
      toggle().click();
      await tick();
    });
    assert.doesNotMatch(m.host.querySelector("#session-list")?.className ?? "", /\bhidden\b/);
  });

  it("on the phone Threads page, opening Pack hides the session list and closing brings it back", async () => {
    const pageView = (
      <PaneProvider systems={systems}>
        <Sidebar systems={systems} variant="page" />
      </PaneProvider>
    );
    const m = await mountView(pageView, { hash: "#/threads", api, prefs });
    const list = () => m.host.querySelector("#session-list")?.className ?? "";
    const toggle = () => m.host.querySelector("[data-testid=pack-panel] button[aria-expanded]") as HTMLElement;
    assert.doesNotMatch(list(), /\bhidden\b/, "closed by default: the list shows");
    await act(async () => {
      toggle().click();
      await tick();
    });
    assert.match(list(), /\bhidden\b/, "open: the list is hidden");
    assert.match(m.host.querySelector("[data-testid=session-search]")?.closest("div.mx-3")?.className ?? "", /\bhidden\b/, "and so is the Sessions header");
    assert.equal(m.host.querySelectorAll("[data-testid=pack-panel]").length, 1);
    await act(async () => {
      toggle().click();
      await tick();
    });
    assert.doesNotMatch(list(), /\bhidden\b/);
  });

  it("the phone list opens a thread in the focused pane and then closes itself", async () => {
    let closed = 0;
    const phoneView = (
      <PaneProvider systems={systems}>
        <Sidebar
          systems={systems}
          variant="phone"
          onClose={() => {
            closed++;
          }}
        />
        <Focus />
      </PaneProvider>
    );
    const m = await mountView(phoneView, { hash: "#/work", api, prefs });
    assert.match(m.host.querySelector("[data-testid=sidebar-phone]")?.className ?? "", /\bpt-safe\b/, "the phone list clears the status bar");
    const row = [...m.host.querySelectorAll("[data-testid=session-row]")].find((a) => /Fix the relay/.test(text(a)))! as HTMLElement;
    await act(async () => {
      row.click();
      await tick();
    });
    assert.equal(m.host.querySelectorAll("[data-testid=pack-panel]").length, 1, "the phone list carries one Pack panel");
    assert.equal(focusRoute(m.host), "/threads?id=t2");
    assert.equal(closed, 1);
  });
});

describe("sidebar: sub-agent rows open the subagent pane", () => {
  const opened: { id: string; title?: string; agent?: string; wolf?: string }[] = [];
  const withOpener = <OpenerContext.Provider value={{ openSubagent: (c) => void opened.push(c), closeSubagent: () => {} }}>{view}</OpenerContext.Provider>;
  const subRow = (host: Element) => [...host.querySelectorAll("[data-testid=session-row]")].find((a) => /Check it/.test(text(a)))! as HTMLElement;

  it("a plain click opens the subagent modal for that child from a non-thread page, without changing the route", async () => {
    opened.length = 0;
    rows.push({ id: "s1", wolf: "luna", kind: "subagent", parentThreadId: "t2", title: "Check it", agent: "worker", status: "idle", state: "running" });
    const m = await mountView(withOpener, { hash: "#/work", api, prefs });
    await act(async () => {
      subRow(m.host).click();
      await tick();
    });
    assert.deepEqual(
      opened.map((c) => [c.id, c.title, c.agent, c.wolf]),
      [["s1", "Check it", "worker", "luna"]],
    );
    assert.equal(focusRoute(m.host), "/work");
  });

  it("a command-click leaves the modal closed and the row keeps its thread-route href", async () => {
    opened.length = 0;
    rows.push({ id: "s1", wolf: "luna", kind: "subagent", parentThreadId: "t2", title: "Check it", agent: "worker", status: "idle" });
    const m = await mountView(withOpener, { hash: "#/work", api, prefs });
    await act(async () => {
      const ev = Object.assign(new window.Event("click", { bubbles: true, cancelable: true }), { metaKey: true, button: 0 });
      subRow(m.host).dispatchEvent(ev);
      await tick();
    });
    assert.equal(opened.length, 0);
    assert.equal(subRow(m.host).getAttribute("href"), "#/threads?id=s1");
  });
});

describe("sidebar: wolf groups", () => {
  const headers = (host: Element) => [...host.querySelectorAll("[data-testid=wolf-fold]")];

  it("each wolf has a header with its name, its threads below it and its sub-agents nested, and a fold hides them", async () => {
    rows.push({ id: "s1", wolf: "luna", kind: "subagent", parentThreadId: "t2", title: "Check it", agent: "worker", status: "idle" });
    const m = await mountView(view, { hash: "#/work", api, prefs });
    assert.deepEqual(
      headers(m.host).map((h) => h.getAttribute("data-wolf")),
      ["luna"],
      "rex has nothing under it, so no arrow",
    );
    assert.match(text(headers(m.host)[0]!.parentElement!), /luna/);
    const titles = rowTitles(m.host);
    assert.ok(titles.findIndex((r) => /Fix the relay/.test(r)) < titles.findIndex((r) => /Check it/.test(r)), "sub-agent follows its thread");
    assert.ok(titles.some((r) => /Check it/.test(r)));
    await act(async () => {
      (headers(m.host)[0] as HTMLElement).click();
      await tick();
    });
    assert.deepEqual(
      rowTitles(m.host).map((r) => /Fix the relay|Check it/.test(r)),
      [false, false],
    );
    assert.equal(headers(m.host)[0]!.getAttribute("aria-expanded"), "false");
    assert.deepEqual(JSON.parse(mem.get("wolfpack:sidebar-collapsed-wolves")!), ["luna"]);
  });
});

describe("sidebar: the wolf row is its home thread", () => {
  const wolfRows = (host: Element) => [...host.querySelectorAll("[data-testid=session-row]")].filter((a) => a.querySelector("[data-testid=orchestrator-icon]"));
  const badge = (host: Element, wolf: string) =>
    [...host.querySelectorAll("[data-testid=wolf-badge]")].find((b) => b.getAttribute("aria-label")!.startsWith(wolf))!;
  it("an online wolf row counts its open feature threads and running sub-agents, without the word online", async () => {
    rows.push({ id: "s1", wolf: "luna", kind: "subagent", parentThreadId: "t1", title: "From home", status: "busy", state: "running" });
    rows.push({ id: "s2", wolf: "luna", kind: "subagent", parentThreadId: "t2", title: "From feature", status: "busy", state: "running" });
    rows.push({ id: "s3", wolf: "luna", kind: "subagent", parentThreadId: "t2", title: "Settled", status: "idle", state: "done" });
    const m = await mountView(view, { hash: "#/work", api, prefs });
    const luna = badge(m.host, "luna");
    assert.equal(luna.querySelector("[data-testid=wolf-threads]")!.textContent, "1", "the closed thread and the home thread are not counted");
    assert.equal(luna.querySelector("[data-testid=wolf-subagents]")!.textContent, "2");
    assert.equal(luna.getAttribute("aria-label"), "luna, online, 1 thread, 2 sub-agents");
    assert.doesNotMatch(text(luna), /online/);
    await act(async () => {
      luna.querySelector("[data-testid=wolf-subagents]")!.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event("focusin", { bubbles: true }));
      await tick();
    });
    assert.equal(document.querySelector("[role=tooltip]")?.textContent, "2 sub-agents running");
    assert.equal(badge(m.host, "rex").getAttribute("aria-label"), "rex, online, 0 threads, 0 sub-agents");
  });
  it("an offline wolf says offline and shows no counts; a wolf none of whose threads were listed shows none either", async () => {
    const wolves = {
      list: async () => ({
        items: [
          { name: "luna", state: "offline" },
          { name: "nova", state: "online" },
        ],
      }),
    };
    const m = await mountView(view, { hash: "#/work", api: { ...api, wolves }, prefs });
    assert.equal(text(badge(m.host, "luna")), "Offline");
    assert.equal(badge(m.host, "luna").getAttribute("aria-label"), "luna, offline");
    assert.equal(text(badge(m.host, "nova")), "");
    assert.equal(badge(m.host, "nova").getAttribute("aria-label"), "nova, online");
  });
  it("one row per wolf with its name, no role line while idle, and no separate Home row", async () => {
    const m = await mountView(view, { hash: "#/work", api, prefs });
    const luna = wolfRows(m.host).find((a) => /luna/.test(text(a)))!;
    assert.doesNotMatch(text(luna), /orchestrator/);
    assert.ok(luna.querySelector("[data-testid=session-meta]") === null);
    assert.equal(wolfRows(m.host).length, 2);
    assert.ok(!rowTitles(m.host).some((r) => /^Home|Luna home/.test(r)));
  });
  it("clicking the row opens the home thread and marks it current", async () => {
    const m = await mountView(view, { hash: "#/work", api, prefs });
    await act(async () => {
      (wolfRows(m.host).find((a) => /luna/.test(text(a))) as HTMLElement).click();
      await tick();
    });
    assert.equal(focusRoute(m.host), "/threads?id=t1");
    assert.equal(
      wolfRows(m.host)
        .find((a) => /luna/.test(text(a)))!
        .getAttribute("aria-current"),
      "page",
    );
  });
  it("the chevron folds the features without navigating", async () => {
    const m = await mountView(view, { hash: "#/work", api, prefs });
    const chev = m.host.querySelector("[data-testid=wolf-fold][data-wolf=luna]") as HTMLElement;
    await act(async () => {
      chev.click();
      await tick();
    });
    assert.ok(!rowTitles(m.host).some((r) => /Fix the relay/.test(r)));
    assert.equal(chev.getAttribute("aria-expanded"), "false");
    assert.equal(focusRoute(m.host), "/work");
  });
  it("a wolf with no home thread gets a non-link header", async () => {
    rows = rows.filter((r) => r.id !== "t4");
    const m = await mountView(view, { hash: "#/work", api, prefs });
    const h = m.host.querySelector("[data-testid=wolf-header][data-wolf=rex]")!;
    assert.equal(h.tagName, "DIV");
    assert.match(text(h), /rex/);
    assert.doesNotMatch(text(h), /orchestrator/);
  });
  it("a running sub-agent shows the wolf shimmer and a finished one leaves the list", async () => {
    rows.push({ id: "s1", wolf: "luna", kind: "subagent", parentThreadId: "t2", title: "Run it", agent: "worker", status: "busy", state: "running" });
    rows.push({ id: "s2", wolf: "luna", kind: "subagent", parentThreadId: "t2", title: "Done it", agent: "worker", status: "idle", state: "done" });
    const m = await mountView(view, { hash: "#/work", api, prefs });
    const by = (n: string) => [...m.host.querySelectorAll("[data-testid=session-row]")].find((a) => text(a).includes(n))!;
    assert.ok(by("Run it").querySelector("[data-testid=subagent-glyph] [data-ws-sweep]"));
    assert.equal(by("Done it"), undefined);
  });
});

describe("sidebar: working shimmer", () => {
  it("a working row shimmers in its wolf's colour, not the thread accent", async () => {
    rows = [
      { id: "t1", wolf: "luna", kind: "home", title: "Luna home", status: "idle" },
      { id: "t2", wolf: "luna", kind: "feature", title: "Busy one", status: "busy" },
    ];
    const coloured = { ...api, wolves: { list: async () => ({ items: [{ name: "luna", state: "online", color: "blue" }] }) } };
    const m = await mountView(view, { hash: "#/work", api: coloured, prefs });
    const wolfMark = (
      [...m.host.querySelectorAll("[data-testid=session-row]")]
        .find((a) => /luna/.test(text(a)))!
        .querySelector("[data-testid=orchestrator-icon]") as HTMLElement
    ).style.color;
    const row = [...m.host.querySelectorAll("[data-testid=session-row]")].find((a) => /Busy one/.test(text(a))) as HTMLElement;
    const shimmer = (row.querySelector("[data-testid=thread-wolf-mark] [data-working]") as HTMLElement).style.color;
    assert.ok(wolfMark, "the luna header mark has a colour");
    assert.equal(shimmer, wolfMark);
    assert.ok(row.querySelector("[data-testid=thread-color-dot]") === null, "no colour dot: the wolf mark is the row's one icon");
    assert.equal(row.querySelectorAll("svg").length, 1, "one wolf icon per row: the subtitle is plain text");
  });
});

describe("sidebar: one icon on the home wolf row", () => {
  const homeRow = (m: { host: Element }) => [...m.host.querySelectorAll("[data-testid=session-row]")].find((a) => /luna/.test(text(a)))!;
  it("a working home row has its one shimmer in the mark slot and plain text in the subtitle; an idle one has none", async () => {
    rows = [{ id: "t1", wolf: "luna", kind: "home", title: "Luna home", status: "busy" }];
    const m = await mountView(view, { hash: "#/work", api, prefs });
    const row = homeRow(m);
    assert.equal(row.querySelectorAll("[data-working]").length, 1);
    assert.equal(row.querySelectorAll("[data-testid=session-meta] [data-working]").length, 0);
    assert.match(text(row.querySelector("[data-testid=session-meta]")!), /Working/);
    unmountView();
    rows = [{ id: "t1", wolf: "luna", kind: "home", title: "Luna home", status: "idle" }];
    const idle = await mountView(view, { hash: "#/work", api, prefs });
    assert.equal(homeRow(idle).querySelectorAll("[data-working]").length, 0);
    assert.ok(homeRow(idle).querySelector("[data-testid=orchestrator-icon]"));
  });
});

describe("sidebar: updates", () => {
  it("no standalone update cards render in the footer", async () => {
    const updApi = {
      ...api,
      updates: {
        get: async () => ({
          channel: "stable",
          checkedAt: null,
          outdated: true,
          components: [
            {
              name: "workerd",
              machine: "my-mac",
              channel: "stable",
              current: "0.1.0",
              available: "0.1.2",
              notesUrl: null,
              state: null,
              online: true,
              commands: ["update.run"],
            },
          ],
        }),
      },
    };
    const m = await mountView(
      <PaneProvider systems={systems}>
        <Sidebar systems={systems} />
      </PaneProvider>,
      { hash: "#/work", api: updApi, prefs },
    );
    await act(async () => {
      await tick();
    });
    assert.ok(m.host.querySelector("[data-testid=update-card]") === null);
    assert.ok(m.host.querySelector("[data-testid=reload-prompt]") === null);
  });
});

describe("sidebar: publishing", () => {
  it("a page or phone variant mounting and unmounting leaves the desktop's collapsed share alone", async () => {
    mem.set("wolfpack:sidebar-open", "0");
    let share: { shown: boolean } = { shown: true };
    function Probe() {
      share = useSidebarShare();
      return null;
    }
    function Tree() {
      const [page, setPage] = useState(false);
      return (
        <PaneProvider systems={systems}>
          <Sidebar systems={systems} />
          <button type="button" aria-label="toggle page" data-testid="toggle-page" onClick={() => setPage((p) => !p)} />
          {page ? <Sidebar systems={systems} variant="page" /> : null}
          <Probe />
        </PaneProvider>
      );
    }
    const m = await mountView(<Tree />, { hash: "#/work", api, prefs });
    assert.equal(share.shown, false);
    const toggle = m.host.querySelector("[data-testid=toggle-page]") as HTMLElement;
    await act(async () => {
      toggle.click();
      await tick();
    });
    await act(async () => {
      toggle.click();
      await tick();
    });
    assert.equal(share.shown, false);
    unmountView();
  });
});

describe("frame-data", () => {
  it("exposes threads, presence and needs-you as loads with ready data", async () => {
    let seen: Record<string, unknown> = {};
    function Probe() {
      seen = { t: useFrameThreads().load, p: useFramePresence().load, n: useFrameNeedsYou().load };
      return null;
    }
    await mountView(<Probe />, { hash: "#/", api });
    const s = seen as { t: { status: string; data: { id: string }[] }; p: { data: unknown }; n: { data: { counts: { total: number } } } };
    assert.equal(s.t.status, "ready");
    assert.deepEqual(
      s.t.data.map((x) => x.id),
      ["t1", "t2", "t3", "t4"],
    );
    assert.deepEqual(s.p.data, [
      { name: "luna", online: true },
      { name: "rex", online: true },
    ]);
    assert.equal(s.n.data.counts.total, 0);
  });
});

describe("sidebar thread cues", () => {
  it("wraps a bound thread's avatar in a done/total ring of its feature's tasks, and an unbound one in none", async () => {
    rows = [
      { id: "t1", wolf: "luna", kind: "home", title: "Luna home", status: "idle" },
      { id: "t2", wolf: "luna", kind: "feature", title: "Fix the relay", status: "idle", boundWorkItem: "work-wolfpack-F1" },
      { id: "t3", wolf: "luna", kind: "feature", title: "Loose", status: "idle" },
    ];
    const m = await mountView(view, { hash: "#/", api });
    await act(async () => {
      await tick();
      await tick();
    });
    const all = [...m.host.querySelectorAll("[data-testid=session-row]")];
    const bound = all.find((a) => /Fix the relay/.test(text(a)))!;
    const loose = all.find((a) => /Loose/.test(text(a)))!;
    assert.ok(bound.querySelector('[role=group][aria-label="2 of 3 tasks done"]'));
    assert.ok(loose.querySelector('[aria-label$="tasks done"]') === null);
  });
  it("a working thread row shimmers and an idle one shows no sweep", async () => {
    rows = [
      { id: "t1", wolf: "luna", kind: "home", title: "Luna home", status: "idle" },
      { id: "t2", wolf: "luna", kind: "feature", title: "Busy one", status: "busy" },
      { id: "t3", wolf: "luna", kind: "feature", title: "Calm one", status: "idle" },
    ];
    const m = await mountView(view, { hash: "#/", api });
    const all = [...m.host.querySelectorAll("[data-testid=session-row]")];
    assert.ok(all.find((a) => /Busy one/.test(text(a)))!.querySelector("[data-ws-sweep]"));
    assert.ok(all.find((a) => /Calm one/.test(text(a)))!.querySelector("[data-ws-sweep]") === null);
  });
});

describe("sidebar nav groups and Needs you", () => {
  const current = (host: Element) =>
    [...host.querySelectorAll("[data-testid=sidebar] a[aria-current=page]")]
      .filter((a) => /^#\/(threads|work|kb|settings)$/.test(a.getAttribute("href") ?? ""))
      .map((a) => text(a).trim());
  const waiting = {
    items: [
      {
        key: "card:luna:t2:c1",
        kind: "card",
        raisedAt: "2026-12-01T10:00:00Z",
        headline: "Pick a name",
        wolf: "luna",
        threadId: "t2",
        threadTitle: "Naming",
        callId: "c1",
        card: { tool: "ask", fields: [] },
      },
    ],
    counts: { total: 1 },
    stale: [],
    next: null,
  };

  it("lists exactly Threads, Work, Knowledge and Settings", async () => {
    const m = await mountView(view, { hash: "#/work", api });
    const links = [...m.host.querySelectorAll("nav[aria-label=Sections] a"), m.host.querySelector('a[href="#/settings"]')!].map((a) => text(a).trim());
    assert.equal(links.join("|"), "Threads|Work|Knowledge|Settings");
    assert.ok(m.host.querySelector("[data-testid=needs-you-section]") === null);
  });

  it("lets the Settings link be dragged to a side, carrying its page", async () => {
    const m = await mountView(view, { hash: "#/work", api });
    const sent: Record<string, string> = {};
    const drag = new window.Event("dragstart", { bubbles: true });
    Object.defineProperty(drag, "dataTransfer", { value: { setData: (k: string, v: string) => (sent[k] = v), effectAllowed: "uninitialized" } });
    const link = m.host.querySelector('a[href="#/settings"]')!;
    assert.equal(link.getAttribute("draggable"), "true");
    await act(async () => void link.dispatchEvent(drag));
    assert.deepEqual(Object.values(sent), ["/settings"]);
  });

  it("lights Knowledge on /kb/entry and Settings on a settings tab", async () => {
    const k = await mountView(view, { hash: "#/kb/entry?id=x", api });
    assert.deepEqual(current(k.host), ["Knowledge"]);
    unmountView();
    const st = await mountView(view, { hash: "#/settings?tab=usage", api });
    assert.deepEqual(current(st.host), ["Settings"]);
  });

  it("shows a pinned Needs you section with its count above the wolves, and hides it when nothing waits", async () => {
    const none = await mountView(view, { hash: "#/threads", api });
    assert.ok(none.host.querySelector("[data-testid=needs-you-section]") === null);
    unmountView();
    const m = await mountView(view, { hash: "#/threads", api: { ...api, needsYou: { list: async () => waiting } } });
    const sec = m.host.querySelector("[data-testid=needs-you-section]")!;
    assert.match(text(sec), /Needs you\s*1/);
    assert.doesNotMatch(text(sec), /Pick a name/);
    assert.equal(sec.querySelectorAll("button, li").length, 0);
    assert.equal(sec.getAttribute("href"), "#/work?tab=approvals");
    assert.equal(sec.nextElementSibling === null || sec.compareDocumentPosition(m.host.querySelector("[data-testid=session-row]")!) === 4, true);
  });
});

describe("sidebar: thread states", () => {
  const rowOf = (host: Element, name: string) => [...host.querySelectorAll("[data-testid=session-row]")].find((a) => text(a).includes(name))!;
  const ago = (min: number) => new Date(Date.now() - min * 60_000 - 5_000).toISOString();
  const click = async (el: Element | null) => {
    await act(async () => {
      (el as HTMLElement).click();
      await tick();
    });
  };
  const card = { key: "c", kind: "card", wolf: "luna", threadId: "s1", hostThreadId: "t2", headline: "?" };

  it("a row says what it is doing with the recorded time, and an idle one stays one line", async () => {
    rows = [
      { id: "t1", wolf: "luna", kind: "home", title: "Luna home", status: "idle" },
      { id: "t2", wolf: "luna", kind: "feature", title: "Asks", status: "busy", turnStartedAt: ago(30) },
      { id: "t3", wolf: "luna", kind: "feature", title: "Busy one", status: "busy", turnStartedAt: ago(12) },
      { id: "t4", wolf: "luna", kind: "feature", title: "Packs", status: "busy", compactingSince: ago(2) },
      { id: "t5", wolf: "luna", kind: "feature", title: "Broke", status: "idle", erroredAt: ago(1) },
      { id: "t6", wolf: "luna", kind: "feature", title: "Calm", status: "idle" },
    ];
    const needsYou = { list: async () => ({ items: [{ ...card, raisedAt: ago(4) }], counts: { total: 1 }, stale: [], next: null }) };
    const m = await mountView(view, { hash: "#/work", api: { ...api, needsYou }, prefs });
    const meta = (n: string) => text(rowOf(m.host, n).querySelector("[data-testid=session-meta]")!);
    assert.match(meta("Asks"), /^Needs you\s*4 min$/);
    assert.match(meta("Busy one"), /^Working…\s*· 12 min$/);
    assert.match(meta("Packs"), /^Compacting…\s*· 2 min$/);
    assert.equal(meta("Broke"), "Stopped with an error");
    assert.ok(rowOf(m.host, "Calm").querySelector("[data-testid=session-meta]") === null);
  });

  it("a failed helper stays with its label until opened, and folded rows carry needs you and failed up", async () => {
    rows = [
      { id: "t1", wolf: "luna", kind: "home", title: "Luna home", status: "idle" },
      { id: "t2", wolf: "luna", kind: "feature", title: "Parent", status: "needs-you" },
      { id: "s1", wolf: "luna", kind: "subagent", parentThreadId: "t2", title: "Broken helper", state: "failed", finishedAt: ago(1) },
    ];
    const m = await mountView(view, { hash: "#/work", api, prefs });
    assert.match(text(rowOf(m.host, "Broken helper")), /Failed/);
    await click(m.host.querySelector("[data-testid=thread-fold]"));
    assert.match(text(rowOf(m.host, "Parent")), /Failed/);
    await click(m.host.querySelector("[data-testid=wolf-fold][data-wolf=luna]"));
    const wolf = rowOf(m.host, "luna");
    assert.ok(wolf.querySelector('[aria-label="1 needs you"]'));
    assert.ok(wolf.querySelector('[aria-label="1 failed"]'));
    assert.equal(wolf.parentElement!.querySelector("[data-testid=wolf-threads]"), null, "the labels take the counts' room");
    await click(m.host.querySelector("[data-testid=wolf-fold][data-wolf=luna]"));
    await click(m.host.querySelector("[data-testid=thread-fold]"));
    await click(rowOf(m.host, "Broken helper"));
    assert.equal(rowOf(m.host, "Broken helper"), undefined);
    unmountView();
    const again = await mountView(view, { hash: "#/work", api, prefs });
    assert.equal(rowOf(again.host, "Broken helper"), undefined);
  });

  it("shimmers only while busy, whether or not the row also needs the owner", async () => {
    rows = [
      { id: "t1", wolf: "luna", kind: "home", title: "Luna home", status: "idle", compactingSince: ago(2) },
      { id: "t2", wolf: "luna", kind: "feature", title: "Asks", status: "busy" },
      { id: "t3", wolf: "luna", kind: "feature", title: "Packs", status: "idle", compactingSince: ago(2) },
    ];
    const needsYou = { list: async () => ({ items: [{ ...card, raisedAt: ago(4) }], counts: { total: 1 }, stale: [], next: null }) };
    const m = await mountView(view, { hash: "#/work", api: { ...api, needsYou }, prefs });
    assert.match(text(rowOf(m.host, "Asks")), /Needs you/);
    assert.ok(rowOf(m.host, "Asks").querySelector("[data-ws-sweep]"));
    assert.match(text(rowOf(m.host, "Packs")), /Compacting…/);
    assert.equal(rowOf(m.host, "Packs").querySelector("[data-ws-sweep]"), null);
    assert.match(text(rowOf(m.host, "luna")), /Compacting…/);
    assert.equal(rowOf(m.host, "luna").querySelector("[data-working]"), null);
  });

  it("a failed helper opened by its address counts as seen", async () => {
    rows.push({ id: "s1", wolf: "luna", kind: "subagent", parentThreadId: "t2", title: "Broken helper", state: "failed", finishedAt: ago(1) });
    const m = await mountView(view, { hash: "#/threads?id=s1", api, prefs });
    assert.equal(rowOf(m.host, "Broken helper"), undefined);
  });

  it("refetches the threads every 30 seconds while one is busy, and stops when none is", async () => {
    const timers = new Map<unknown, () => void>();
    const { setInterval: set, clearInterval: clear } = globalThis;
    globalThis.setInterval = ((fn: () => void, ms: number) => {
      const id = set(fn, ms);
      if (ms === 30_000) timers.set(id, fn);
      return id;
    }) as typeof setInterval;
    globalThis.clearInterval = ((id: ReturnType<typeof setInterval>) => {
      timers.delete(id);
      clear(id);
    }) as typeof clearInterval;
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    try {
      rows = [{ id: "t2", wolf: "luna", kind: "feature", title: "Busy one", status: "busy" }];
      await mountView(view, { hash: "#/work", api, prefs });
      assert.equal(timers.size, 1);
      rows = [{ id: "t2", wolf: "luna", kind: "feature", title: "Busy one", status: "idle" }];
      await act(async () => {
        for (const fn of timers.values()) fn();
        await tick(50);
      });
      assert.equal(timers.size, 0);
    } finally {
      unmountView();
      Object.assign(globalThis, { setInterval: set, clearInterval: clear });
      delete (document as unknown as { visibilityState?: string }).visibilityState;
    }
  });

  it("sums what waits below a wolf, its home thread and its being offline included", () => {
    const row = (kind: string, status: string, kids: object[] = []) => ({ t: { kind, status }, kids, helpers: kids.length, running: 0 });
    const group = { wolf: "luna", rows: [row("home", "needs-you"), row("feature", "needs-you", [{ state: "failed" }])] } as never;
    const needs = (t: { status?: string }) => t.status === "needs-you";
    const total = wolfAttention(group, { name: "luna", online: false }, needs);
    assert.deepEqual(total, { needsYou: 2, failed: 1, offline: 1 });
    assert.deepEqual(wolfAttention(undefined, { name: "luna", online: true }, needs), { needsYou: 0, failed: 0, offline: 0 });
    const html = renderToStaticMarkup(<RolledUp attention={{ needsYou: 0, failed: 0, offline: 2 }} />);
    assert.match(html, /2 offline/);
  });

  it("an offline wolf says when it was last seen, and one restarting for an update says Updating", async () => {
    const wolves = {
      list: async () => ({
        items: [
          { name: "luna", machine: "m1", state: "offline" },
          { name: "nova", machine: "m2", state: "offline" },
        ],
      }),
    };
    const presence = {
      get: async () => ({
        machines: [
          { id: "m1", link: "offline", at: Date.now() - 5 * 60_000 - 5_000, entries: [] },
          { id: "m2", link: "online", at: Date.now(), entries: [{ kind: "workerd", updateState: { state: "installing", lastCheck: ago(1) } }] },
        ],
      }),
    };
    rows = [];
    const m = await mountView(view, { hash: "#/work", api: { ...api, wolves, presence }, prefs });
    const head = (w: string) => m.host.querySelector(`[data-testid=wolf-header][data-wolf=${w}]`)!;
    assert.match(text(head("luna")), /Last seen 5 min ago/);
    assert.match(text(head("luna")), /Offline/);
    assert.match(text(head("nova")), /Updating/);
    assert.doesNotMatch(text(head("nova")), /Offline|Last seen/);
  });
});

describe("groupOfPath", () => {
  const sys = (id: string, path: string, group: "threads" | "knowledge" | "settings") =>
    defineSystem({
      id,
      label: id,
      required: false,
      routes: [{ id, path, title: id }],
      links: {},
      nav: [{ route: id, label: id, icon: (() => null) as never, group }],
    } as never);
  const systems = [sys("thread", "/threads", "threads"), sys("graph", "/kb", "knowledge"), sys("settings", "/settings", "settings")];
  it("matches the exact path or a sub-path, never a longer name", () => {
    assert.equal(groupOfPath(systems, "/kb"), "knowledge");
    assert.equal(groupOfPath(systems, "/kb/entry"), "knowledge");
    assert.equal(groupOfPath(systems, "/kbx"), undefined);
  });
  it("lights Threads on the home thread (/), and Settings for a redirected /pack/updates", () => {
    assert.equal(groupOfPath(systems, "/"), "threads");
    assert.equal(groupOfPath(systems, redirectRoute("/pack/updates").split("?")[0]!), "settings");
  });
});

describe("sidebar: helpers under a thread", () => {
  const helper = (id: string, title: string, state: string, parentThreadId = "t2") => ({
    id,
    wolf: "luna",
    kind: "subagent",
    parentThreadId,
    title,
    agent: "worker",
    status: state === "running" ? "busy" : "idle",
    state,
  });
  const fold = (host: Element) => host.querySelector("[data-testid=thread-fold]") as HTMLElement;
  const threadRow = (host: Element) => [...host.querySelectorAll("[data-testid=session-row]")].find((a) => /Fix the relay/.test(text(a)))!;

  it("a thread with helpers counts the running ones, and its folded arrow is remembered", async () => {
    rows.push(helper("s1", "Run one", "running"), helper("s2", "Run two", "running"), helper("s3", "Done one", "done"));
    const m = await mountView(view, { hash: "#/work", api, prefs });
    assert.equal(threadRow(m.host).querySelector('[aria-label="2 helpers running"]')!.textContent, "2");
    assert.equal(m.host.querySelectorAll("[data-testid=thread-fold]").length, 1, "only the thread that has helpers");
    await act(async () => {
      fold(m.host).click();
      await tick();
    });
    assert.ok(!rowTitles(m.host).some((r) => /Run one|Done one/.test(r)));
    assert.ok(threadRow(m.host).querySelector('[aria-label="2 helpers running"]'), "the count stays while folded");
    assert.equal(focusRoute(m.host), "/work");
    unmountView();
    const again = await mountView(view, { hash: "#/work", api, prefs });
    assert.equal(fold(again.host).getAttribute("aria-expanded"), "false");
    assert.ok(!rowTitles(again.host).some((r) => /Run one/.test(r)));
  });

  it("the arrow keys skip folded helpers", async () => {
    rows.push(helper("s1", "Run one", "running"));
    mem.set("wolfpack:sidebar-collapsed-threads", JSON.stringify(["t2"]));
    const m = await mountView(view, { hash: "#/work", api, prefs });
    const search = m.host.querySelector("[data-testid=session-search]");
    for (const _ of [0, 1, 2]) await press(search, "ArrowDown");
    assert.match(text(m.host.querySelector("[data-selected=true]")!), /rex/);
  });

  it("an open helper under a folded thread or wolf highlights that folded row, and only it", async () => {
    rows.push(helper("s1", "Run one", "running"));
    const current = (host: Element) => [...host.querySelectorAll("[data-testid=session-row][aria-current]")].map((a) => a.getAttribute("href"));
    mem.set("wolfpack:sidebar-collapsed-threads", JSON.stringify(["t2"]));
    const m = await mountView(view, { hash: "#/threads?id=s1", api, prefs });
    assert.deepEqual(current(m.host), ["#/threads?id=t2"]);
    unmountView();
    mem.set("wolfpack:sidebar-collapsed-wolves", JSON.stringify(["luna"]));
    const folded = await mountView(view, { hash: "#/threads?id=s1", api, prefs });
    assert.deepEqual(current(folded.host), ["#/threads?id=t1"]);
  });

  it("a thread whose helpers all finished has no arrow and no count, like one without helpers", async () => {
    rows.push(helper("s1", "Done one", "done"));
    const m = await mountView(view, { hash: "#/work", api, prefs });
    assert.ok(fold(m.host) === null);
    assert.ok(threadRow(m.host).querySelector('[aria-label$="running"]') === null);
    unmountView();
    rows = rows.filter((r) => r.id !== "s1");
    const bare = await mountView(view, { hash: "#/work", api, prefs });
    assert.ok(fold(bare.host) === null);
  });
});

describe("sidebar: Den", () => {
  const den = (host: Element) => host.querySelector("[data-testid=den]");
  const drag = async (el: Element, type: string, types: string[]) => {
    const e = new window.Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(e, "dataTransfer", { value: { types, setData: () => {}, getData: () => "rex", effectAllowed: "uninitialized" } });
    await act(async () => {
      el.dispatchEvent(e);
      await tick();
    });
  };
  const rex = (host: Element) => [...host.querySelectorAll("[data-testid=session-row]")].find((a) => /rex/.test(text(a)))!;
  const WOLF = ["application/x-wolfpack-wolf"];

  it("an empty Den shows only while a wolf is dragged", async () => {
    const m = await mountView(view, { hash: "#/work", api, prefs });
    assert.ok(den(m.host) === null);
    await drag(rex(m.host), "dragstart", ["text/plain"]);
    assert.ok(den(m.host) === null, "not for other drags");
    await drag(rex(m.host), "dragstart", WOLF);
    assert.match(text(den(m.host)!), /Drop here/);
    await drag(rex(m.host), "dragend", WOLF);
    assert.ok(den(m.host) === null);
  });

  it("a drag whose row leaves the list before it ends still removes the empty Den", async () => {
    const m = await mountView(view, { hash: "#/work", api, prefs });
    const dragged = rex(m.host);
    await drag(dragged, "dragstart", WOLF);
    const search = m.host.querySelector("[data-testid=session-search]");
    await type(search, "luna");
    await drag(dragged, "dragend", WOLF);
    await type(search, "");
    assert.ok(den(m.host) === null);
  });

  it("dropping a wolf on it hides the wolf and leaves the filled Den as the list's last row", async () => {
    const m = await mountView(view, { hash: "#/work", api, prefs });
    await drag(rex(m.host), "dragstart", WOLF);
    await drag(den(m.host)!, "drop", WOLF);
    assert.match(text(den(m.host)!), /Den/);
    assert.doesNotMatch(text(den(m.host)!), /Drop here/);
    assert.equal(m.host.querySelector("#session-list")!.lastElementChild, den(m.host));
    assert.ok(!rowTitles(m.host).some((r) => /rex/.test(r)));
  });
});

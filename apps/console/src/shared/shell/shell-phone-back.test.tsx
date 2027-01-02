/** Seam: the shell on a phone (src/shared/shell Shell). A thread page has one Back, in the pane header, which opens the thread list; other pages and the desktop keep the history Back. */
import { mountView, unmountView, tick, location } from "../../testing/mount-view.tsx";
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

const mem = new Map<string, string>();
const localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
};
class FakeResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
Object.assign(location, { pathname: "/", search: "" });
let desktop = false;
const win = window as unknown as Record<string, unknown>;
const matchMedia = (q: string) => ({ matches: desktop && /min-width:\s*768/.test(q), media: q, addEventListener() {}, removeEventListener() {} });
const hist = {
  state: null as unknown,
  pushState(s: unknown, _t: string, url: string) {
    hist.state = s;
    location.hash = url;
  },
  replaceState(s: unknown, _t: string, url: string) {
    hist.state = s;
    location.hash = url;
  },
};
Object.assign(win, { history: hist, localStorage, ResizeObserver: FakeResizeObserver, scrollY: 0, innerWidth: 390, innerHeight: 844, matchMedia });
Object.assign(globalThis, {
  ResizeObserver: FakeResizeObserver,
  matchMedia,
  getComputedStyle: () => ({ getPropertyValue: () => "" }),
  requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
  cancelAnimationFrame: (h: number) => clearTimeout(h),
});

const { Shell } = await import("./shell.tsx");
const { SystemsProvider } = await import("./systems-context.tsx");
const { ConnectionBanner } = await import("../app/connection-banner.tsx");
type Systems = Parameters<typeof Shell>[0]["systems"];

const systems = [
  {
    id: "thread",
    links: {},
    nav: [{ label: "Threads", icon: () => null, route: "threads", group: "threads" }],
    routes: [{ id: "threads", path: "/threads", title: "Threads", view: () => <a href="#/threads?id=a">thread</a> }],
  },
  {
    id: "work",
    links: {},
    nav: [{ label: "Work", icon: () => null, route: "work", group: "work" }],
    routes: [{ id: "work", path: "/work", title: "Work", view: () => <div>work</div> }],
  },
] as unknown as Systems;
const api = {
  threads: { list: async () => ({ items: [] }) },
  wolves: { list: async () => ({ items: [] }) },
  needsYou: { list: async () => ({ items: [], counts: { total: 0, card: 0, approval: 0, conflict: 0, loop: 0 } }) },
};
const prefs = { read: async () => ({ value: null }), write: async () => {} };
const view = (
  <SystemsProvider systems={systems} hidden={[]}>
    <Shell systems={systems} />
  </SystemsProvider>
);
const settle = () => act(async () => void (await tick(40)));
const backs = () => [...document.querySelectorAll<HTMLButtonElement>('button[aria-label^="Back"]')];

beforeEach(() => {
  mem.clear();
  desktop = false;
  document.body.innerHTML = "";
});
afterEach(() => unmountView());

describe("the phone's Back to list", () => {
  it("is the only back button on a thread, opens the thread list with no history, and stays plain Back elsewhere", async () => {
    await mountView(view, { hash: "#/threads?id=a", api, prefs });
    await settle();
    assert.deepEqual(
      backs().map((b) => [b.getAttribute("aria-label"), b.disabled]),
      [["Back to list", false]],
    );
    await act(async () => {
      backs()[0]!.click();
      await tick();
    });
    assert.equal(location.hash, "#/threads");
    unmountView();
    mem.clear();
    await mountView(view, { hash: "#/work", api, prefs });
    await settle();
    assert.deepEqual(
      backs().map((b) => [b.getAttribute("aria-label"), b.disabled]),
      [["Back", true]],
    );
    unmountView();
    mem.clear();
    desktop = true;
    await mountView(view, { hash: "#/threads?id=a", api, prefs });
    await settle();
    assert.ok(document.querySelector('button[aria-label="Back to list"]') === null);
  });
});

describe("the connection banner", () => {
  it("publishes its height while it shows and clears it when it goes", async () => {
    const proto = HTMLElement.prototype as unknown as { getBoundingClientRect: () => { height: number } };
    const real = proto.getBoundingClientRect;
    proto.getBoundingClientRect = () => ({ height: 48 });
    const banner = <ConnectionBanner state={{ status: "reconnecting" } as never} />;
    const shell = (b: React.ReactNode) => (
      <SystemsProvider systems={systems} hidden={[]}>
        <Shell systems={systems} banner={b} />
      </SystemsProvider>
    );
    try {
      await mountView(shell(banner), { hash: "#/threads?id=a", api, prefs });
      await settle();
      assert.ok(document.body.textContent?.includes("Reconnecting to the hub"));
      assert.equal(document.documentElement.style.getPropertyValue("--banner-h"), "48px");
      unmountView();
      assert.equal(document.documentElement.style.getPropertyValue("--banner-h"), "0px");
    } finally {
      proto.getBoundingClientRect = real;
    }
  });
});

describe("the phone bar", () => {
  it("shows one item per nav group and no More button", async () => {
    await mountView(view, { hash: "#/work", api, prefs });
    await settle();
    const bar = document.querySelector("nav[aria-label=Phone]")!;
    assert.deepEqual(
      [...bar.querySelectorAll("a")].map((a) => a.textContent),
      ["Threads", "Work"],
    );
    assert.ok(bar.querySelector("button[aria-label=More]") === null);
  });
});

describe("needs-you notifications", () => {
  it("are raised by the shell itself, on a phone with no sidebar mounted and on the home thread", async () => {
    const made: string[] = [];
    class N {
      static permission = "granted";
      constructor(title: string, o?: { body?: string }) {
        made.push(`${title}:${o?.body}`);
      }
      onclick: unknown = null;
    }
    (globalThis as Record<string, unknown>).Notification = N;
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    const card = { key: "card:luna:t1:c1", kind: "card", raisedAt: "2026-12-01T10:00:00Z", headline: "x", wolf: "luna", threadId: "t1", callId: "c1" };
    const state = { items: [] as unknown[] };
    const nApi = {
      ...api,
      needsYou: { list: async () => ({ items: state.items, counts: { total: state.items.length, card: 1, approval: 0, conflict: 0 }, stale: [], next: null }) },
    };
    const m = await mountView(
      <SystemsProvider systems={systems} hidden={[]}>
        <Shell systems={systems} notify />
      </SystemsProvider>,
      { hash: "#/", api: nApi, prefs },
    );
    await settle();
    assert.ok(document.querySelector("[data-testid=sidebar]") === null);
    state.items = [card];
    await act(async () => {
      m.hub.emit("needs-you", "needs-you.changed");
      await tick(400);
    });
    assert.deepEqual(made, ["luna:Question: x"]);
    delete (globalThis as Record<string, unknown>).Notification;
    delete (document as unknown as Record<string, unknown>).visibilityState;
  });
});

describe("the phone's slide between the list and a thread", () => {
  it("is marked only until its animation ends, or shortly after when none runs", async () => {
    const marked = () => document.querySelector("[data-slide]")?.getAttribute("data-slide") ?? null;
    const click = async (el: HTMLElement) => {
      await act(async () => {
        const e = new (window as unknown as { Event: typeof Event }).Event("click", { bubbles: true, cancelable: true });
        Object.assign(e, { button: 0 });
        el.dispatchEvent(e);
        await tick();
      });
    };
    const open = () => click(document.querySelector<HTMLElement>('a[href="#/threads?id=a"]:not(nav a)')!);
    await mountView(view, { hash: "#/threads", api, prefs });
    await settle();
    await open();
    assert.equal(marked(), "forward");
    const ended = new (window as unknown as { Event: typeof Event }).Event("animationend", { bubbles: true });
    Object.assign(ended, { animationName: "wp-slide-forward" });
    await act(async () => void document.querySelector("[data-slide] > *")!.dispatchEvent(ended));
    assert.equal(marked(), null, "the animation ended");
    await click(backs()[0]!);
    assert.equal(marked(), "back");
    await act(async () => void (await tick(1100)));
    assert.equal(marked(), null, "no animation ran");
  });
});

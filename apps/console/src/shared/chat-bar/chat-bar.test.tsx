/** Seam: the shell's floating chat bar (src/shared/shell Shell → ChatBarHost) over two real panes: mounted once, attached to the focused pane's thread, one stream with a pane on the same thread, cards open in a pane, docked into the pane's slot. Fake SDK client, in a DOM. */
import { setWide } from "../../testing/dom.ts";
import { mountView, unmountView, tick, location, button } from "../../testing/mount-view.tsx";
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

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
    location.hash = url;
  },
  replaceState(s: unknown, _t: string, url: string) {
    hist.state = s;
    location.hash = url;
  },
};
class FakeResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
Object.assign(location, { pathname: "/", search: "" });
const win = window as unknown as Record<string, unknown>;
Object.assign(win, {
  localStorage,
  history: hist,
  ResizeObserver: FakeResizeObserver,
  scrollY: 0,
  innerWidth: 1280,
  innerHeight: 800,
  matchMedia: (q: string) => ({ matches: /min-width:\s*768/.test(q), media: q, addEventListener() {}, removeEventListener() {} }),
});
Object.assign(globalThis, {
  ResizeObserver: FakeResizeObserver,
  matchMedia: win.matchMedia,
  getComputedStyle: () => ({ getPropertyValue: () => "" }),
  requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
  cancelAnimationFrame: (h: number) => clearTimeout(h),
});

const { resetSupersededAsks } = await import("./ask-note.ts");
const { Shell } = await import("../shell/shell.tsx");
const { SystemsProvider } = await import("../shell/systems-context.tsx");
const { SystemsContext: SlotSystems } = await import("../slots.tsx");
const { useLayout } = await import("../panes/pane-context.tsx");
const { ThreadPage } = await import("../../systems/thread/views/index.ts");
const { AskBarSlot } = await import("../../systems/thread/views/ask/ask-mounts.tsx");
const { createSdkThreadApi } = await import("../../systems/thread/api/sdk.ts");
const { useHashQuery } = await import("../shell/route-seam.ts");
const { BAR_EXTRAS } = await import("../thread/chat-bar.ts");
const { setVizActive } = await import("./viz-mode.ts");
const { DICTATION_AUTOSEND_EVENT } = await import("./space-dictation.ts");
const { openRunInChat } = await import("./run/run-open.ts");
const { requestCard, resetWantedCard } = await import("./run/wanted-card.tsx");
type Systems = Parameters<typeof Shell>[0]["systems"];

const THREAD_A = "howler/a";
const THREAD_B = "howler/b";
const row = (id: string, title: string) => ({
  id,
  wolf: "howler",
  kind: "feature",
  title,
  status: "idle",
  messages: [],
  pendingCards: [],
  busy: false,
  lastEventId: 1,
});
let rowA: Record<string, unknown> = {};
let hubBusy = false;
let subRows: Record<string, unknown>[] = [];
const rows = () => [{ ...row(THREAD_A, "Alpha"), ...rowA }, row(THREAD_B, "Bravo"), ...subRows];
let holdSubmit = false;
let holdList = false;
const calls: string[] = [];
let loopRows: Record<string, unknown>[] | Error = [];
let loopRuns: Record<string, Record<string, unknown>[]> = {};
let needRows: Record<string, unknown>[] = [];
const questionnaire = { callId: "c1", card: { title: "Which lamp?", tool: "ask", fields: [], steps: [{ title: "One", fields: [] }] } };

let opened: string[] = [];
let readById: (() => Promise<never>) | null = null;
function fakeClient(cards: unknown[] = []) {
  opened = [];
  const detailOf = (id: string) => {
    if (id.endsWith("gone")) throw Object.assign(new Error("no thread"), { status: 404 });
    return { ...rows().find((r) => r.id === id)!, pendingCards: id === THREAD_A ? cards : [] };
  };
  const settled = (r: Record<string, unknown>) => r.kind === "subagent" && ["done", "failed", "stopped"].includes(r.state as string);
  const threads = {
    list: async () => (holdList ? new Promise<never>(() => {}) : { items: rows().filter((r) => !settled(r) && !(r as { archived?: boolean }).archived) }),
    get: async ({ path }: { path: { id: string } }) => (readById ? readById() : detailOf(path.id)),
    stream: async function* ({ path }: { path: { id: string } }, o: { signal?: AbortSignal }) {
      opened.push(path.id);
      yield { type: "snapshot", thread: detailOf(path.id) };
      await new Promise<void>((resolve) => {
        if (o.signal?.aborted) return resolve();
        o.signal?.addEventListener("abort", () => resolve());
      });
    },
    children: async () => ({ items: [] }),
    saveCardPage: async () => ({}),
    putCardNote: async () => ({}),
    submitCard: async ({ path, body }: { path: { callId: string }; body: unknown }) => void calls.push(`submitCard ${path.callId} ${JSON.stringify(body)}`),
    submit: async (a?: { path?: { id: string }; body?: { input?: string; whenBusy?: string } }) => {
      calls.push(`submit ${a?.body?.input ?? ""}`);
      calls.push(`submittedTo ${a?.path?.id}`);
      if (a?.body?.whenBusy) calls.push(`whenBusy ${a.body.whenBusy}`);
      if (hubBusy && a?.body?.whenBusy === "reject") throw new Error("A turn is already running — try again in a moment.");
      if (holdSubmit) await new Promise(() => {});
      return { messageId: "m", disposition: "started" };
    },
    abort: async ({ path }: { path: { id: string } }) => void calls.push(`abort ${path.id}`),
    update: async ({ path, body }: { path: { id: string }; body: unknown }) => void calls.push(`update ${path.id} ${JSON.stringify(body)}`),
    getFocus: async () => ({ workspace: null, itemId: null }),
    answerCard: async ({ path, body }: { path: { callId: string }; body: unknown }) => {
      calls.push(`answerCard ${path.callId} ${JSON.stringify(body)}`);
      return { disposition: "queued" };
    },
  };
  const api = {
    threads,
    wolves: { list: async () => ({ items: [{ name: "howler", state: "online" }] }) },
    needsYou: { list: async () => ({ items: needRows, counts: { total: needRows.length, approvals: 0 }, stale: [] }) },
    work: {
      listLoops: async () => {
        if (loopRows instanceof Error) throw loopRows;
        return { timezone: "UTC", items: loopRows, next: null };
      },
      listLoopRuns: async ({ path }: { path: { id: string } }) => ({ items: loopRuns[path.id] ?? [], next: null }),
    },
    stt: { token: async () => ({ token: "t" }) },
    models: { list: async () => ({ models: [{ id: "opus-9", label: "Opus 9", default: true }], source: "builtin" }) },
  };
  const kept = new Map<string, unknown>(); // what was written (the drafts) reads back
  const prefs = {
    read: async (key: string) => ({ value: kept.get(key) ?? "sdk" }),
    write: async (key: string, value: unknown) => void kept.set(key, value),
  };
  return { api, prefs, threads };
}

let client = fakeClient();
function ThreadView() {
  const id = useHashQuery().get("id") ?? "";
  const api = React.useMemo(() => createSdkThreadApi(client.threads as never), []);
  return <ThreadPage api={api} id={id} />;
}
const WorkView = () => <div data-testid="work-view">work</div>;
const systems = [
  { id: "thread", nav: [], routes: [{ id: "threads", path: "/threads", title: "Threads", view: ThreadView }] },
  { id: "work", nav: [], links: {}, routes: [{ id: "work", path: "/work", title: "Work", view: WorkView }] },
  { id: "loops", nav: [], routes: [{ id: "loops", path: "/loops", title: "Loops", view: WorkView }] },
] as unknown as Systems;

let ctl!: ReturnType<typeof useLayout>["ctl"];
let layoutNow!: ReturnType<typeof useLayout>["layout"];
function Probe() {
  const v = useLayout();
  ctl = v.ctl;
  layoutNow = v.layout;
  return null;
}
// The Shell mounts the PaneProvider itself; the probe rides in through the `banner` slot, which sits inside it.
const view = (
  <SlotSystems.Provider value={[{ id: "thread", slots: { "chatbar.ask": AskBarSlot } }] as never}>
    <SystemsProvider systems={systems} hidden={[]}>
      <Shell systems={systems} banner={<Probe />} />
    </SystemsProvider>
  </SlotSystems.Provider>
);

const bars = () => document.querySelectorAll('[data-testid="chat-bar"]');
const chip = () => document.querySelector('[data-testid="chat-bar-chip"]')?.getAttribute("title") ?? "";
const route = (id: string) => `%2Fthreads%3Fid%3D${encodeURIComponent(encodeURIComponent(id))}`;
const TWO_THREADS = `#/~p=${route(THREAD_A)}~${route(THREAD_B)}&r=0.5&o=0`;
const settle = () => act(async () => void (await tick(40)));

const typeInto = async (f: HTMLTextAreaElement, v: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(f), "value")!.set!.call(f, v);
    f.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event("input", { bubbles: true }));
    await tick(10);
  });
  await settle();
};

async function mount(hash: string, cards: unknown[] = []) {
  client = fakeClient(cards);
  await mountView(view, { hash, api: client.api, prefs: client.prefs });
  await settle();
}

beforeEach(() => {
  mem.clear();
  hist.state = null;
  document.body.innerHTML = "";
  BAR_EXTRAS.cards = false;
  rowA = {};
  subRows = [];
  loopRows = [];
  loopRuns = {};
  readById = null;
  needRows = [];
  holdSubmit = false;
  holdList = false;
  calls.length = 0;
  resetSupersededAsks();
  resetWantedCard();
});
afterEach(() => {
  unmountView();
  BAR_EXTRAS.cards = false;
});

describe("the floating chat bar in the shell", () => {
  it("mounts once above two panes and survives navigation and layout changes", async () => {
    await mount(TWO_THREADS);
    assert.equal(bars().length, 1);
    assert.ok(document.querySelector('[data-testid="den-strip"]') === null, "no wolf circles above the bar");
    await act(async () => ctl.navigate(1, "/work"));
    await settle();
    await act(async () => ctl.focus(1));
    await settle();
    assert.equal(layoutNow.panes.length, 2);
    assert.equal(bars().length, 1);
    await act(async () => ctl.openInOther(0, "/work"));
    await settle();
    assert.equal(bars().length, 1);
    await act(async () => ctl.focus(0));
    await settle();
    assert.equal(bars().length, 1);
  });

  it("attaches to the focused pane's thread, and keeps the last one when no pane shows a thread", async () => {
    await mount(TWO_THREADS);
    assert.match(chip(), /Alpha/);
    await act(async () => ctl.focus(1));
    await settle();
    assert.match(chip(), /Bravo/);
    await act(async () => {
      ctl.navigate(0, "/work");
      ctl.navigate(1, "/work");
    });
    await settle();
    assert.equal(bars()[0]!.getAttribute("data-state"), "minimized", "no pane shows a thread: collapsed");
    await act(async () => (document.querySelector('[data-testid="chat-bar-expand"]') as HTMLElement).click());
    await settle();
    assert.match(chip(), /Bravo/, "still the last thread");
    assert.equal(bars().length, 1);
  });

  it("a bar and a thread pane on the same thread open ONE stream", async () => {
    await mount(`#/threads?id=${encodeURIComponent(THREAD_A)}`);
    assert.match(chip(), /Alpha/);
    assert.deepEqual(opened, [THREAD_A]);
  });

  it("docks into the focused thread pane's slot, and floats over the pane area when the pane shows another page", async () => {
    await mount(`#/~p=${route(THREAD_A)}~%2Fwork&r=0.5&o=0`);
    const slot = document.querySelector('[data-testid="thread-dock-slot"]')!;
    assert.ok(slot.querySelector('[data-testid="chat-bar"]'), "in the slot");
    assert.equal(bars()[0]!.getAttribute("data-docked"), "true");
    await act(async () => ctl.focus(1));
    await settle();
    assert.ok(slot.querySelector('[data-testid="chat-bar"]') === null);
    assert.equal(bars().length, 1);
    assert.equal(bars()[0]!.getAttribute("data-docked"), null);
  });

  it("on the phone the bar floats, not as a full-width dock with a top border", async () => {
    setWide(false);
    const was = win.matchMedia;
    win.matchMedia = (q: string) => ({ matches: /max-width:\s*767/.test(q), media: q, addEventListener() {}, removeEventListener() {} });
    globalThis.matchMedia = win.matchMedia as never;
    try {
      mem.set("wolfpack:chatbar:attached-thread", JSON.stringify({ wolf: "howler", slug: "a", threadId: THREAD_A }));
      await mount("#/work");
      const bar = bars()[0]!;
      assert.doesNotMatch(bar.className, /border-t/);
    } finally {
      win.matchMedia = was;
      globalThis.matchMedia = was as never;
      setWide(true);
    }
  });

  it("opening a thread page attaches the bar to that thread and docks it into the page, on desktop and on the phone", async () => {
    for (const wide of [true, false]) {
      setWide(wide);
      await mount(`#/threads?id=${encodeURIComponent(THREAD_A)}`);
      assert.match(chip(), /Alpha/, wide ? "wide" : "phone");
      assert.ok(document.querySelector('[data-testid="thread-dock-slot"] [data-testid="chat-bar"]'), wide ? "wide: docked" : "phone: docked");
      unmountView();
    }
    setWide(true);
  });

  it("pads only the scrolling pane the floating bar floats over with the bar's reserve, not the pane beside it", async () => {
    mem.set("wolfpack:chatbar:attached-thread", JSON.stringify({ wolf: "howler", slug: "a", threadId: THREAD_A }));
    const proto = (window as unknown as { Element: { prototype: { getBoundingClientRect?: () => unknown } } }).Element.prototype;
    const was = proto.getBoundingClientRect;
    proto.getBoundingClientRect = function (this: Element) {
      const box = (left: number, width: number, height: number) => ({ left, width, height, top: 0, right: left + width, bottom: height, x: left, y: 0 });
      const pane = this.getAttribute("data-pane");
      if (pane === "0") return box(0, 600, 800);
      if (pane === "1") return box(600, 600, 800);
      if (this.getAttribute("data-testid") === "chat-bar") return box(100, 400, 120);
      return box(0, 0, 0);
    };
    try {
      await mount("#/~p=%2Fwork~%2Fwork&r=0.5&o=0");
      const pane = (i: number) => document.querySelector(`[data-pane="${i}"]`)!;
      assert.equal(pane(0).getAttribute("data-bar-reserve"), "true");
      assert.equal(pane(1).getAttribute("data-bar-reserve"), null);
      assert.equal(document.documentElement.style.getPropertyValue("--chat-bar-reserve"), "152px");
    } finally {
      if (was) proto.getBoundingClientRect = was;
      else delete proto.getBoundingClientRect;
    }
  });

  it("on the phone the reserve is the bar's top edge to the viewport bottom, minus the tab bar the page already pads for", async () => {
    mem.set("wolfpack:chatbar:attached-thread", JSON.stringify({ wolf: "howler", slug: "a", threadId: THREAD_A }));
    const proto = (window as unknown as { Element: { prototype: { getBoundingClientRect?: () => unknown } } }).Element.prototype;
    const was = proto.getBoundingClientRect;
    const wasMq = win.matchMedia;
    const wasH = window.innerHeight;
    setWide(false);
    win.matchMedia = (q: string) => ({ matches: /max-width:\s*767/.test(q), media: q, addEventListener() {}, removeEventListener() {} });
    globalThis.matchMedia = win.matchMedia as never;
    Object.defineProperty(window, "innerHeight", { value: 844, configurable: true });
    const nav = document.createElement("nav");
    nav.setAttribute("aria-label", "Phone");
    document.body.appendChild(nav);
    proto.getBoundingClientRect = function (this: Element) {
      const box = (top: number, height: number) => ({ left: 0, width: 390, height, top, right: 390, bottom: top + height, x: 0, y: top });
      if (this.getAttribute("data-testid") === "chat-bar") return box(600, 100);
      if (this === nav) return box(788, 56);
      return box(0, 0);
    };
    try {
      await mount("#/work");
      await act(async () => (document.querySelector('[data-testid="chat-bar-expand"]') as HTMLElement).click());
      await settle();
      assert.equal(document.documentElement.style.getPropertyValue("--chat-bar-reserve"), "244px"); // 844 - 600: from the bar's top edge to the viewport bottom, tab bar included
      // Re-measuring must not drop the room for a moment: a page scrolled to its end would jump under the finger.
      const rootStyle = document.documentElement.style;
      const styleProto = Object.getPrototypeOf(rootStyle) as CSSStyleDeclaration;
      const remove = styleProto.removeProperty;
      const removed: string[] = [];
      styleProto.removeProperty = function (name: string) {
        removed.push(name);
        return remove.call(this, name);
      };
      try {
        await act(async () => ctl.navigate(0, "/work?x=1"));
      } finally {
        styleProto.removeProperty = remove;
      }
      assert.ok(!removed.includes("--chat-bar-reserve"));
    } finally {
      nav.remove();
      Object.defineProperty(window, "innerHeight", { value: wasH, configurable: true });
      if (was) proto.getBoundingClientRect = was;
      else delete proto.getBoundingClientRect;
      win.matchMedia = wasMq;
      globalThis.matchMedia = wasMq as never;
      setWide(true);
    }
  });

  it("on the phone every other page opens with the round icon, and a thread with the docked bar", async () => {
    const wasMq = win.matchMedia;
    setWide(false);
    win.matchMedia = (q: string) => ({ matches: /max-width:\s*767/.test(q), media: q, addEventListener() {}, removeEventListener() {} });
    globalThis.matchMedia = win.matchMedia as never;
    const state = () => bars()[0]?.getAttribute("data-state");
    const docked = () => !!document.querySelector('[data-testid="thread-dock-slot"] [data-testid="chat-bar"] textarea');
    const go = async (to: string) => {
      await act(async () => ctl.navigate(0, to));
      await settle();
    };
    try {
      mem.set("wolfpack:chatbar:attached-thread", JSON.stringify({ wolf: "howler", slug: "a", threadId: THREAD_A }));
      await mount("#/work");
      assert.equal(state(), "minimized", "a cold open on Work");
      await act(async () => (document.querySelector('[data-testid="chat-bar-expand"]') as HTMLElement).click());
      await settle();
      assert.notEqual(state(), "minimized", "one tap opens it, and it stays");
      const field = () => document.querySelector('[data-testid="chat-bar"] textarea') as HTMLTextAreaElement;
      await typeInto(field(), "half a thought");
      await go("/loops");
      assert.equal(state(), "minimized", "the next page");
      await act(async () => (document.querySelector('[data-testid="chat-bar-expand"]') as HTMLElement).click());
      await settle();
      assert.equal(field().value, "half a thought");
      await go(`/threads?id=${encodeURIComponent(THREAD_B)}`);
      assert.ok(docked(), "a thread opens with the message box");
      await go("/work");
      assert.equal(state(), "minimized", "leaving the thread");
    } finally {
      win.matchMedia = wasMq;
      globalThis.matchMedia = wasMq as never;
      setWide(true);
    }
  });

  const resizable = () => {
    const was = win.matchMedia;
    const listeners = new Set<() => void>();
    let phone = true;
    win.matchMedia = (q: string) => ({
      get matches() {
        return phone ? /max-width:\s*767/.test(q) : /min-width:\s*768/.test(q);
      },
      media: q,
      addEventListener: (_: string, fn: () => void) => void listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => void listeners.delete(fn),
    });
    globalThis.matchMedia = win.matchMedia as never;
    setWide(false);
    return {
      setPhone: async (v: boolean) => {
        phone = v;
        await act(async () => {
          setWide(!v);
          for (const fn of [...listeners]) fn();
        });
        await settle();
      },
      restore: () => {
        win.matchMedia = was;
        globalThis.matchMedia = was as never;
        setWide(true);
      },
    };
  };

  it("on a phone a cold open with nothing stored shows the round icon, and a tap keeps the bar open", async () => {
    const media = resizable();
    try {
      subRows = [{ ...row("howler/home", "Home"), kind: "home" }];
      await mount("#/work");
      assert.equal(bars()[0]!.getAttribute("data-state"), "minimized");
      await act(async () => (document.querySelector('[data-testid="chat-bar-expand"]') as HTMLElement).click());
      await settle();
      assert.notEqual(bars()[0]!.getAttribute("data-state"), "minimized");
    } finally {
      media.restore();
    }
  });

  it("widening a phone past 768px drops the automatic collapse, and keeps one the owner chose", async () => {
    const media = resizable();
    const state = () => bars()[0]!.getAttribute("data-state");
    try {
      mem.set("wolfpack:chatbar:attached-thread", JSON.stringify({ wolf: "howler", slug: "a", threadId: THREAD_A }));
      await mount("#/work");
      assert.equal(state(), "minimized");
      await media.setPhone(false);
      assert.equal(state(), "open", "the phone's own collapse");
      await media.setPhone(true);
      assert.equal(state(), "minimized", "rotated back to portrait on the same page");
      await media.setPhone(false);
      await act(async () => (document.querySelector('[data-testid="chat-bar-minimize"]') as HTMLElement).click());
      await media.setPhone(true);
      await media.setPhone(false);
      assert.equal(state(), "minimized", "the owner's");
    } finally {
      media.restore();
    }
  });

  it("on desktop, leaving a thread while the lists are still loading collapses the bar", async () => {
    holdList = true;
    await mount(`#/threads?id=${encodeURIComponent(THREAD_A)}`);
    await act(async () => ctl.navigate(0, "/work"));
    await act(async () => void (await tick(40, { settle: false })));
    assert.equal(bars()[0]?.getAttribute("data-state"), "minimized");
  });

  it("in visualization mode the bar leaves the thread pane's dock and floats, and docks again when the mode ends", async () => {
    await mount(`#/threads?id=${encodeURIComponent(THREAD_A)}`);
    assert.equal(bars()[0]!.getAttribute("data-docked"), "true");
    await act(async () => setVizActive({ wolf: "howler", threadId: THREAD_A }));
    await settle();
    assert.equal(bars()[0]!.getAttribute("data-docked"), null);
    assert.ok(document.querySelector('[data-testid="frame-badges-chat"]'), "the row leads with the chat icon that leaves the mode");
    await act(async () => setVizActive(null));
    await settle();
    assert.equal(bars()[0]!.getAttribute("data-docked"), "true");
  });

  it("a Space-hold with the bar collapsed autosends to the attached thread, and an unclaimed Esc cancels a live dictation", async () => {
    mem.set("wolfpack:chatbar:attached-thread", JSON.stringify({ wolf: "howler", slug: "a", threadId: THREAD_A }));
    const mic = { getUserMedia: () => new Promise(() => {}) }; // the run stays "connecting" until stopped
    const nav = globalThis.navigator;
    const nodeCustomEvent = globalThis.CustomEvent;
    Object.assign(globalThis, { CustomEvent: (window as unknown as { CustomEvent: unknown }).CustomEvent }); // the DOM's own, so window.dispatchEvent accepts the bar's events
    Object.defineProperty(nav, "mediaDevices", { value: mic, configurable: true });
    const sentTo: unknown[] = [];
    const onSend = (e: Event) => void sentTo.push((e as CustomEvent).detail);
    window.addEventListener(DICTATION_AUTOSEND_EVENT, onSend);
    const press = (type: "keydown" | "keyup", key: string) =>
      act(
        async () =>
          void document.body.dispatchEvent(
            Object.assign(new (window as unknown as { Event: typeof Event }).Event(type, { bubbles: true, cancelable: true }), {
              key,
              code: key === " " ? "Space" : key,
              repeat: false,
            }),
          ),
      );
    try {
      await mount("#/work");
      await act(async () => (document.querySelector('[data-testid="chat-bar-minimize"]') as HTMLElement).click());
      await settle();
      assert.ok(document.querySelector("[data-chat-composer]") === null, "collapsed: no composer is mounted");
      await press("keydown", " ");
      await act(async () => void (await tick(350)));
      await press("keyup", " ");
      await settle();
      assert.deepEqual(sentTo, [{ wolf: "howler", threadId: THREAD_A }]);
      // Esc: a live run (a tap on Space toggles one) is cancelled by a bare Esc nothing else claimed.
      await press("keydown", " ");
      await press("keyup", " ");
      await settle();
      const live = () => document.querySelector('[data-testid="chat-bar-icon-meter"]') !== null;
      assert.equal(live(), true, "a run is live");
      await press("keydown", "Escape");
      await settle();
      assert.equal(live(), false, "Esc ended the run");
    } finally {
      window.removeEventListener(DICTATION_AUTOSEND_EVENT, onSend);
      delete (nav as unknown as Record<string, unknown>).mediaDevices;
      Object.assign(globalThis, { CustomEvent: nodeCustomEvent });
    }
  });

  it("a full-screen viewer panel silences the focus-chat-bar shortcut", async () => {
    const { ViewerPanel } = await import("../../systems/thread/views/viewer-panel.tsx");
    const { openView, clearViewer } = await import("../viewer/viewer-store.ts");
    const { createRoot } = await import("react-dom/client");
    const nodeCustomEvent = globalThis.CustomEvent;
    Object.assign(globalThis, { CustomEvent: (window as unknown as { CustomEvent: unknown }).CustomEvent });
    let asked = 0;
    const onFocus = () => void asked++;
    window.addEventListener("wolfpack:kbd-focus-chat-bar", onFocus);
    const host = document.createElement("div");
    const root = createRoot(host);
    const press = () =>
      act(
        async () =>
          void window.dispatchEvent(
            Object.assign(new (window as unknown as { Event: typeof Event }).Event("keydown", { cancelable: true }), { key: "j", metaKey: true }),
          ),
      );
    try {
      await mount("#/work");
      document.body.appendChild(host);
      openView("howler", "howler/full", { kind: "work", id: "a" });
      await act(async () => root.render(<ViewerPanel wolf="howler" threadId="howler/full" readers={{}} />));
      const toggle = () => act(async () => (host.querySelector('[data-testid="viewer-full"]') as HTMLElement).click());
      await toggle();
      await press();
      assert.equal(asked, 0);
      await toggle();
      await press();
      assert.equal(asked, 1);
    } finally {
      act(() => root.unmount());
      clearViewer("howler", "howler/full");
      window.removeEventListener("wolfpack:kbd-focus-chat-bar", onFocus);
      Object.assign(globalThis, { CustomEvent: nodeCustomEvent });
    }
  });

  it("a bar card's Open thread opens the thread in the other pane and leaves the focused pane alone", async () => {
    BAR_EXTRAS.cards = true;
    mem.set("wolfpack:chatbar:attached-thread", JSON.stringify({ wolf: "howler", slug: "a", threadId: THREAD_A }));
    await mount("#/work", [questionnaire]);
    assert.equal(layoutNow.panes.length, 1);
    const open = document.querySelector('[data-testid="bar-card-open"]') as HTMLElement | null;
    assert.ok(open, "the bar shows the card");
    await act(async () => open!.click());
    await settle();
    assert.equal(layoutNow.panes.length, 2);
    assert.equal(layoutNow.panes[0]!.route, "/work");
    assert.match(layoutNow.panes[1]!.route, /threads\?id=howler%2Fa/);
  });

  /** The questionnaire shows only after the owner taps the badge in the bar's top row: an arriving card never opens it. */
  const openQs = async () => {
    assert.ok(document.querySelector('[data-testid="ask-sheet"]') === null, "a waiting card does not open by itself");
    assert.ok(!(document.body.textContent ?? "").includes("Questions waiting"), "no Questions waiting strip");
    await act(async () => (document.querySelector('[aria-label^="Open questions ("]') as HTMLElement).click());
    await settle();
  };

  it("an open ask on the thread page, the bar row and the composer all sit in ONE bordered frame; the composer is the note box and its send button is Next/Submit", async () => {
    BAR_EXTRAS.cards = false; // the shipped default: paged asks show in the bar through `ask`
    setWide(true);
    const paged = {
      callId: "c2",
      threadId: THREAD_A,
      card: {
        title: "Which lamp?",
        tool: "ask",
        paged: true,
        fields: [
          { id: "a", kind: "single", label: "Name?", options: [{ value: "x", label: "X" }] },
          { id: "b", kind: "free-text", label: "Why?" },
        ],
        steps: [{ fields: ["a"] }, { fields: ["b"] }],
      },
    };
    await mount(`#/threads?id=${encodeURIComponent(THREAD_A)}`, [paged]);
    await openQs();
    const bar = document.querySelector('[data-testid="chat-bar"]')!;
    const frame = bar.querySelector('[data-testid="chat-bar-frame"]') as HTMLElement;
    assert.match(frame.className, /rounded-2xl border/);
    assert.equal(frame.style.borderColor, "var(--bar-frame)");
    assert.equal((bar as HTMLElement).style.getPropertyValue("--bar-frame"), "var(--wolf-accent)");
    const sheet = frame.querySelector('[data-testid="ask-sheet"]')!;
    assert.doesNotMatch(sheet.className, /border|rounded/, "the ask draws no frame of its own");
    const order = Array.from(frame.querySelectorAll("*"));
    const at = (el: Element | null) => order.indexOf(el!);
    const progress = frame.querySelector('[data-testid="ask-progress"]');
    const controls = frame.querySelector('[data-testid="chat-bar-controls"]');
    const field = frame.querySelector('[data-testid="chat-bar-field"]');
    assert.ok(
      at(progress) >= 0 && at(progress) < at(sheet.querySelector('[data-testid="ask-body"]')) && at(sheet) < at(controls) && at(controls) < at(field),
      "progress, ask, bar row, composer in order",
    );
    assert.equal(document.querySelectorAll('[data-testid="ask-sheet"]').length, 1, "none floating above the bar");
    assert.equal(sheet.querySelectorAll("textarea[aria-label^='Add a note']").length, 0, "no note box inside the ask");
    assert.equal(frame.querySelector('[data-testid="replace-hint"]')?.textContent ?? null, null);
    const send = frame.querySelector('[data-testid="chat-bar-send"]') as HTMLElement;
    assert.equal(send.textContent, "Next");
    const lower = frame.querySelector('[data-testid="chat-bar-lower"]')!;
    assert.doesNotMatch(lower.className, /rounded|border-x|border-b/);
    // Typing in the bar's composer stays the bar's own thread draft, answered or not.
    const f = field as HTMLTextAreaElement;
    await act(async () => void (sheet.querySelector('[data-testid="ask-option"]') as HTMLElement).click());
    await settle();
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(f), "value")!.set!.call(f, "a note");
      f.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event("input", { bubbles: true }));
      await tick(10);
    });
    await settle();
    const { getAskNote } = await import("./ask-note.ts");
    assert.equal(getAskNote(THREAD_A, "c2"), "", "the bar's text is never the ask's note");
    assert.equal(f.value, "a note");
    assert.equal(f.getAttribute("placeholder")?.startsWith("Message"), true, "the bar keeps its normal placeholder");
  });

  it("on a wide feature thread with the side panel open and the shipped bar defaults (cards off), the one ask sits inside the docked bar's frame, with no replace hint", async () => {
    BAR_EXTRAS.cards = false;
    BAR_EXTRAS.ask = true;
    setWide(true);
    // THREAD_A is a feature thread (row kind "feature"); the viewer column is open beside it.
    const { setPanelOpen } = await import("../../systems/thread/model/panel-host.ts");
    setPanelOpen(true);
    const paged = {
      callId: "c9",
      threadId: THREAD_A,
      card: { title: "Which lamp?", tool: "ask", paged: true, fields: [{ id: "a", kind: "free-text", label: "Name?" }] },
    };
    await mount(`#/threads?id=${encodeURIComponent(THREAD_A)}`, [paged]);
    await openQs();
    const asks = document.querySelectorAll('[data-testid="ask-sheet"]');
    assert.equal(asks.length, 1, "exactly one ask");
    assert.ok(document.querySelector('[data-testid="chat-bar-frame"] [data-testid="ask-sheet"]'), "inside the bar's frame");
    assert.equal(document.querySelector('[data-testid="replace-hint"]')?.textContent ?? null, null);
  });

  it("with the shipped defaults the bar's composer drives a paged ask: one Next, Next/Back/Skip work after the pointer focuses the composer, and Submit leaves the bar's draft out of it", async () => {
    BAR_EXTRAS.cards = false;
    BAR_EXTRAS.ask = true;
    setWide(true);
    const paged = {
      callId: "c3",
      threadId: THREAD_A,
      card: {
        title: "Lamp",
        tool: "ask",
        paged: true,
        fields: [
          { id: "a", kind: "free-text", optional: true, label: "One?" },
          { id: "b", kind: "free-text", optional: true, label: "Two?" },
          { id: "c", kind: "free-text", optional: true, label: "Three?" },
        ],
        steps: [
          { title: "P1", fields: ["a"] },
          { title: "P2", fields: ["b"] },
          { title: "P3", fields: ["c"] },
        ],
      },
    };
    await mount(`#/threads?id=${encodeURIComponent(THREAD_A)}`, [paged]);
    await openQs();
    const frame = document.querySelector('[data-testid="chat-bar-frame"]') as HTMLElement;
    const title = () => frame.querySelector('[data-testid="ask-page-title"]')?.textContent;
    const send = () => frame.querySelector('[data-testid="chat-bar-send"]') as HTMLElement;
    // A real pointer press focuses the control first; that must not fold the ask.
    const press = async (el: Element) => {
      await act(async () => {
        el.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event("focusin", { bubbles: true }));
        (el as HTMLElement).click();
        await tick(10);
      });
      await settle();
    };
    assert.equal(Array.from(frame.querySelectorAll("button")).filter((b) => b.textContent === "Next").length, 1, "one Next");
    assert.equal(title(), "P1");
    const skip = () => press(frame.querySelector('[data-testid="ask-skip"]')!);
    await skip(); // Skip question marks the page's question done so Next is enabled
    await press(send());
    assert.equal(title(), "P2");
    await press(frame.querySelector('[data-testid="ask-back"]')!);
    assert.equal(title(), "P1");
    await press(send());
    await skip();
    await press(send());
    assert.equal(title(), "P3");
    await skip();
    assert.equal(send().textContent, "Submit");
    const f = frame.querySelector('[data-testid="chat-bar-field"]') as HTMLTextAreaElement;
    await act(async () => {
      f.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event("focusin", { bubbles: true }));
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(f), "value")!.set!.call(f, "my note");
      f.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event("input", { bubbles: true }));
      await tick(10);
    });
    await settle();
    await press(send());
    const sub = calls.find((c) => c.startsWith("submitCard c3"));
    assert.ok(sub, "submitted");
    assert.doesNotMatch(sub!, /my note/);
    assert.equal(
      (frame.querySelector('[data-testid="chat-bar-field"]') as HTMLTextAreaElement | null)?.value,
      "my note",
      "the bar draft is intact after Submit",
    );
  });

  it("an ask put away leaves the composer a full rounded box with the badge staying in the top row", async () => {
    BAR_EXTRAS.cards = true;
    setWide(true);
    const paged = {
      callId: "c2",
      threadId: THREAD_A,
      card: { title: "Which lamp?", tool: "ask", paged: true, fields: [{ id: "a", kind: "free-text", label: "Name?" }] },
    };
    await mount(`#/threads?id=${encodeURIComponent(THREAD_A)}`, [paged]);
    await openQs();
    const away = document.querySelector('[aria-label="Collapse the questions"]') as HTMLElement;
    await act(async () => away.click());
    await settle();
    const bar = document.querySelector('[data-testid="chat-bar"]')!;
    assert.ok(bar.querySelector('[data-testid="ask-reopen"]') === null, "no strip");
    assert.ok(bar.querySelector('[aria-label="Open questions (1)"]'), "the badge stays");
    assert.ok(bar.querySelector('[data-testid="ask-sheet-host"]') === null);
    const composer = Array.from(bar.querySelectorAll("div")).find((d) => /relative shrink-0 rounded-xl border bg-card/.test(d.className))!;
    assert.doesNotMatch(composer.className, /rounded-t-none/);
    assert.match(composer.parentElement!.firstElementChild!.className, /mb-2/);
  });

  it("a minimized bar with an ask pending is only the round button with its count; one tap opens the bar on the questions (no Questions waiting chip)", async () => {
    BAR_EXTRAS.cards = true;
    setWide(true);
    const paged = {
      callId: "c4",
      threadId: THREAD_A,
      card: { title: "Which lamp?", tool: "ask", paged: true, fields: [{ id: "a", kind: "free-text", label: "Name?" }] },
    };
    needRows = [{ key: "card:howler:a:c4", kind: "card", raisedAt: "2026-12-01T09:00:00.000Z", headline: "Which lamp?" }];
    await mount(`#/threads?id=${encodeURIComponent(THREAD_A)}`, [paged]);
    await act(async () => (document.querySelector('[data-testid="chat-bar-minimize"]') as HTMLElement).click());
    await settle();
    assert.equal(document.querySelector("[data-chat-composer]") === null, true, "collapsed: no composer");
    assert.ok(document.querySelector('[data-testid="bar-ask-chip"]') === null);
    assert.ok(!(document.body.textContent ?? "").includes("Questions waiting"));
    assert.equal(document.querySelector('[data-testid="chat-bar-icon-count"]')?.textContent, "1");
    await act(async () => (document.querySelector('[data-testid="chat-bar-expand"]') as HTMLElement).click());
    await settle();
    assert.ok(document.querySelector('[data-testid="ask-sheet"]'), "one tap: the bar is open on the card");
  });

  it("on a phone, sending a message while the questions are put away closes them: no strip, no sheet (work-wolfpack-MxtERAW)", async () => {
    BAR_EXTRAS.cards = false;
    setWide(false);
    const was = win.matchMedia;
    win.matchMedia = (q: string) => ({ matches: /max-width:\s*767/.test(q), media: q, addEventListener() {}, removeEventListener() {} });
    globalThis.matchMedia = win.matchMedia as never;
    try {
      mem.set("wolfpack:chatbar:attached-thread", JSON.stringify({ wolf: "howler", slug: "a", threadId: THREAD_A }));
      const paged = {
        callId: "c7",
        threadId: THREAD_A,
        card: { title: "Which lamp?", tool: "ask", paged: true, fields: [{ id: "a", kind: "free-text", label: "Name?" }] },
      };
      await mount(`#/threads?id=${encodeURIComponent(THREAD_A)}`, [paged]);
      assert.ok(document.querySelector('[data-testid="ask-reopen"]') === null, "no strip");
      assert.ok(document.querySelector('[data-testid="chat-bar"] [aria-label="Open questions (1)"]'), "the badge stands in for the collapsed questions");
      await typeInto(document.querySelector('[data-testid="chat-bar-field"]') as HTMLTextAreaElement, "never mind");
      await act(async () => void (document.querySelector('[data-testid="chat-bar-send"]') as HTMLElement).click());
      await settle();
      assert.ok(document.querySelector('[data-testid="ask-reopen"]') === null);
      assert.ok(document.querySelector('[data-testid="ask-sheet"]') === null);
    } finally {
      win.matchMedia = was;
      globalThis.matchMedia = was as never;
      setWide(true);
    }
  });

  it("with the questions open and nothing answered, Send is a plain message that closes them; after an answer it stays Submit with the note (work-wolfpack-MxtERAW)", async () => {
    BAR_EXTRAS.cards = false;
    setWide(true);
    const paged = {
      callId: "c8",
      threadId: THREAD_A,
      card: { title: "Lamp", tool: "ask", paged: true, fields: [{ id: "a", kind: "free-text", optional: true, label: "One?" }] },
    };
    await mount(`#/threads?id=${encodeURIComponent(THREAD_A)}`, [paged]);
    await openQs();
    const frame = document.querySelector('[data-testid="chat-bar-frame"]') as HTMLElement;
    const field = () => frame.querySelector('[data-testid="chat-bar-field"]') as HTMLTextAreaElement;
    const hint = () => frame.querySelector('[data-testid="replace-hint"]')?.textContent ?? null;
    await typeInto(field(), "forget the lamp");
    assert.equal(hint(), "Message the thread (closes the questions)");
    await act(async () => void (frame.querySelector('[data-testid="chat-bar-send"]') as HTMLElement).click());
    await settle();
    assert.ok(document.querySelector('[data-testid="ask-sheet"]') === null);
    assert.equal(
      calls.some((c) => c.startsWith("submitCard c8")),
      false,
      "no answers were sent",
    );
    assert.ok(calls.includes("submit forget the lamp"), "the text went to the thread as a plain message");
  });

  it("a message sent while a questionnaire that stays is open leaves its sheet up and says so (work-wolfpack-Iw9THXy)", async () => {
    BAR_EXTRAS.cards = false;
    setWide(true);
    const paged = {
      callId: "c9stays",
      threadId: THREAD_A,
      card: { title: "Lamp", tool: "ask", paged: true, meta: { stays: true }, fields: [{ id: "a", kind: "free-text", optional: true, label: "One?" }] },
    };
    const child = { ...paged, callId: "c9child", threadId: "howler/sub", source: { kind: "subagent", label: "sub" }, card: { ...paged.card, meta: {} } };
    await mount(`#/threads?id=${encodeURIComponent(THREAD_A)}`, [paged, child]);
    await openQs();
    const frame = document.querySelector('[data-testid="chat-bar-frame"]') as HTMLElement;
    await typeInto(frame.querySelector('[data-testid="chat-bar-field"]') as HTMLTextAreaElement, "one thing first");
    assert.equal(frame.querySelector('[data-testid="replace-hint"]')?.textContent, "Message the thread (questions stay open)");
    await act(async () => void (frame.querySelector('[data-testid="chat-bar-send"]') as HTMLElement).click());
    await settle();
    assert.ok(document.querySelector('[data-testid="ask-sheet"]') !== null);
    const send = () => frame.querySelector('[data-testid="chat-bar-send"]') as HTMLElement;
    await act(async () =>
      (await import("./ask-note.ts")).setAskAction(THREAD_A, "c9stays", {
        label: "Submit",
        ariaLabel: "Submit",
        disabled: false,
        busy: false,
        answered: true,
        press: () => {},
      }),
    );
    assert.equal(send().dataset.mode, "ask");
    await typeInto(frame.querySelector('[data-testid="chat-bar-field"]') as HTMLTextAreaElement, "and another");
    assert.equal(send().dataset.mode, "queue", "an answered page does not take the Send button away");
    assert.equal(frame.querySelector('[data-testid="replace-hint"]')?.textContent, "Message the thread (questions stay open)");
  });

  it("on a phone the bar's composer is never joined to an ask", async () => {
    BAR_EXTRAS.cards = true;
    setWide(false);
    const wideQuery = win.matchMedia;
    win.matchMedia = (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} });
    globalThis.matchMedia = win.matchMedia as never;
    try {
      const paged = {
        callId: "c2",
        threadId: THREAD_A,
        card: { title: "Which lamp?", tool: "ask", paged: true, fields: [{ id: "a", kind: "free-text", label: "Name?" }] },
      };
      await mount(`#/threads?id=${encodeURIComponent(THREAD_A)}`, [paged]);
      assert.ok(document.querySelector('[data-testid="chat-bar"] [data-testid="ask-sheet-host"]') === null);
      assert.equal(
        Array.from(document.querySelectorAll('[data-testid="chat-bar"] div')).some((d) => /rounded-t-none/.test(d.className)),
        false,
      );
    } finally {
      win.matchMedia = wideQuery;
      globalThis.matchMedia = wideQuery as never;
      setWide(true);
    }
  });

  it("on a phone the floating bar over another page shows the pending questionnaire", async () => {
    BAR_EXTRAS.cards = false;
    setWide(false);
    const was = win.matchMedia;
    win.matchMedia = (q: string) => ({ matches: /max-width:\s*767/.test(q), media: q, addEventListener() {}, removeEventListener() {} });
    globalThis.matchMedia = win.matchMedia as never;
    try {
      mem.set("wolfpack:chatbar:attached-thread", JSON.stringify({ wolf: "howler", slug: "a", threadId: THREAD_A }));
      const paged = {
        callId: "c2",
        threadId: THREAD_A,
        card: { title: "Which lamp?", tool: "ask", paged: true, fields: [{ id: "a", kind: "free-text", label: "Name?" }] },
      };
      needRows = [{ key: "card:howler:a:c2", kind: "card", raisedAt: "2026-12-01T09:00:00.000Z", headline: "Which lamp?" }];
      await mount("#/work", [paged]);
      assert.equal(document.querySelector('[data-testid="chat-bar-icon-count"]')?.textContent, "1");
      assert.ok(document.querySelector('[data-testid="ask-sheet"]') === null);
      await act(async () => (document.querySelector('[data-testid="chat-bar-expand"]') as HTMLElement).click());
      await settle();
      assert.ok(document.querySelector('[data-testid="chat-bar"] [data-testid="ask-sheet"]'), "tapping the badge opens the pages");
    } finally {
      win.matchMedia = was;
      globalThis.matchMedia = was as never;
      setWide(true);
    }
  });

  for (const [name, hash, minimize] of [
    ["on the thread page, docked", `#/threads?id=${encodeURIComponent(THREAD_A)}`, false],
    ["over another page", "#/work", false],
    ["minimized", `#/threads?id=${encodeURIComponent(THREAD_A)}`, true],
  ] as const) {
    it(`on a phone a pending questionnaire reaches the owner: ${name} (work-wolfpack-F6ZzDMk)`, async () => {
      BAR_EXTRAS.cards = true;
      setWide(false);
      const was = win.matchMedia;
      win.matchMedia = (q: string) => ({ matches: /max-width:\s*767/.test(q), media: q, addEventListener() {}, removeEventListener() {} });
      globalThis.matchMedia = win.matchMedia as never;
      try {
        mem.set("wolfpack:chatbar:attached-thread", JSON.stringify({ wolf: "howler", slug: "a", threadId: THREAD_A }));
        const paged = {
          callId: "c9",
          threadId: THREAD_A,
          card: { title: "Which lamp?", tool: "ask", paged: true, fields: [{ id: "a", kind: "free-text", label: "Name?" }] },
        };
        needRows = [{ key: "card:howler:a:c9", kind: "card", raisedAt: "2026-12-01T09:00:00.000Z", headline: "Which lamp?" }];
        await mount(hash, [paged]);
        if (minimize) {
          await act(async () => (document.querySelector('[data-testid="chat-bar-minimize"]') as HTMLElement).click());
          await settle();
          assert.ok(document.querySelector('[data-testid="bar-ask-chip"]') === null, "no chip");
          assert.equal(document.querySelector('[data-testid="chat-bar-icon-count"]')?.textContent, "1");
          await act(async () => (document.querySelector('[data-testid="chat-bar-expand"]') as HTMLElement).click());
          await settle();
          assert.ok(document.querySelector('[data-testid="ask-sheet"]'), "one tap opens the questions");
          return;
        }
        if (document.querySelector('[data-testid="chat-bar-expand"]')) {
          await act(async () => (document.querySelector('[data-testid="chat-bar-expand"]') as HTMLElement).click());
          await settle();
        }
        const bar = document.querySelector('[data-testid="chat-bar"]')!;
        const strip = bar.querySelector('[aria-label="Open questions (1)"]') as HTMLElement | null;
        if (strip) {
          await act(async () => strip.click());
          await settle();
        }
        assert.ok(bar.querySelector('[data-testid="ask-sheet"]'), "the pages render in the bar");
      } finally {
        win.matchMedia = was;
        globalThis.matchMedia = was as never;
        setWide(true);
      }
    });
  }

  it("on a phone, leaving the thread page collapses the bar to a round button clear of the tab bar, a manual expand sticks, and returning docks it again", async () => {
    BAR_EXTRAS.cards = true;
    setWide(false);
    const was = win.matchMedia;
    win.matchMedia = (q: string) => ({ matches: /max-width:\s*767/.test(q), media: q, addEventListener() {}, removeEventListener() {} });
    globalThis.matchMedia = win.matchMedia as never;
    try {
      const paged = {
        callId: "c7",
        threadId: THREAD_A,
        card: { title: "Which lamp?", tool: "ask", paged: true, fields: [{ id: "a", kind: "free-text", label: "Name?" }] },
      };
      await mount(`#/threads?id=${encodeURIComponent(THREAD_A)}`, [paged]);
      const state = () => document.querySelector('[data-testid="chat-bar"]')?.getAttribute("data-state");
      assert.equal(state(), "open", "expanded on the thread page");
      await act(async () => ctl.navigate(0, "/work"));
      await settle();
      assert.equal(state(), "minimized", "collapsed after navigating away");
      const icon = document.querySelector('[data-testid="chat-bar"]') as HTMLElement;
      assert.equal(icon.style.top, "", "not placed top-left");
      assert.match(icon.style.bottom, /--tab-bar-h/, "bottom offset includes the tab bar and the safe area in it");
      assert.ok(document.querySelector('[data-testid="bar-ask-chip"]') === null);
      await act(async () => (document.querySelector('[data-testid="chat-bar-expand"]') as HTMLElement).click());
      await settle();
      assert.equal(state(), "open", "a manual expand stays");
      await act(async () => ctl.navigate(0, `/threads?id=${encodeURIComponent(THREAD_A)}`));
      await settle();
      assert.equal(state(), "open");
      assert.equal(document.querySelector('[data-testid="chat-bar"]')!.getAttribute("data-layout"), "dock");
    } finally {
      win.matchMedia = was;
      globalThis.matchMedia = was as never;
      setWide(true);
    }
  });

  it("a docked bar in the dock layout on a wide page hosts the ask inside its own frame, with no sheet outside it", async () => {
    BAR_EXTRAS.cards = true;
    setWide(true);
    const was = win.matchMedia;
    // The bar's phone query matches (short coarse screen) while the page is still 768px+ wide: the bar draws its dock layout.
    win.matchMedia = (q: string) => ({
      matches: /max-width:\s*767/.test(q) || /min-width:\s*768/.test(q),
      media: q,
      addEventListener() {},
      removeEventListener() {},
    });
    globalThis.matchMedia = win.matchMedia as never;
    try {
      const paged = {
        callId: "c2",
        threadId: THREAD_A,
        card: { title: "Which lamp?", tool: "ask", paged: true, fields: [{ id: "a", kind: "free-text", label: "Name?" }] },
      };
      await mount(`#/threads?id=${encodeURIComponent(THREAD_A)}`, [paged]);
      const bar = document.querySelector('[data-testid="chat-bar"]')!;
      assert.equal(bar.getAttribute("data-layout"), "dock");
      await openQs();
      const inline = bar.querySelector('[data-testid="bar-ask-inline"]');
      assert.ok(inline, "the dock hosts the ask");
      assert.ok(inline!.querySelector('[data-testid="ask-sheet"]'));
      assert.equal(document.querySelectorAll('[data-testid="ask-sheet"]').length, 1, "no sheet outside the bar");
    } finally {
      win.matchMedia = was;
      globalThis.matchMedia = was as never;
      setWide(true);
    }
  });

  const RUN = "howler/loop-one";
  const runRow = (id: string, extra: Record<string, unknown> = {}) => ({
    ...row(id, "Fix one flaky test · r-0123456789a"),
    kind: "loop",
    closed: true,
    closedReason: "loop run finished",
    ...extra,
  });
  const el = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

  it("a finished loop run stored from before a reload keeps the normal composer, says it finished, and sends", async () => {
    subRows = [runRow(RUN)];
    mem.set("wolfpack:chatbar:attached-thread", JSON.stringify({ wolf: "howler", slug: "loop-one", threadId: RUN }));
    await mount("#/work");
    await settle();
    assert.match(chip(), /Fix one flaky test\. Switch/);
    assert.equal(el("chat-bar-closed"), null);
    assert.match(el("chat-bar-finished-run")?.textContent ?? "", /Finished/);
    assert.match(el("chat-bar-run-hint")?.textContent ?? "", /next scheduled run starts fresh/);
    const field = document.querySelector<HTMLTextAreaElement>('[data-testid="chat-bar"] textarea')!;
    await typeInto(field, "open a normal PR");
    await act(async () => el("chat-bar-send")!.click());
    await settle();
    assert.ok(calls.includes("submit open a normal PR"), calls.join());
  });

  it("says a wanted question could not be loaded when its first read fails, unless the live thread already shows it", async () => {
    const want = async (cards: unknown[]) => {
      resetWantedCard();
      mem.set("wolfpack:chatbar:attached-thread", JSON.stringify({ wolf: "howler", slug: "a", threadId: THREAD_A }));
      await mount("#/work", cards);
      await settle();
      readById = async () => {
        await tick(20);
        throw new Error("hub down");
      };
      await act(async () => requestCard("howler", THREAD_A, "c1"));
      await settle();
      await settle();
      readById = null;
      return el("wanted-gone")?.textContent ?? "";
    };
    assert.match(await want([]), /Could not load this question.*Back/);
    await unmountView();
    assert.equal(await want([questionnaire]), "");
    resetWantedCard();
  });

  it("opening a run moves the chat to it, with one tap back to the thread it was on", async () => {
    subRows = [runRow(RUN), runRow("howler/loop-two")];
    mem.set("wolfpack:chatbar:attached-thread", JSON.stringify({ wolf: "howler", slug: "a", threadId: THREAD_A }));
    await mount("#/work");
    const open = async (id: string) => {
      await act(async () => openRunInChat(id));
      await settle();
    };
    await open(RUN);
    assert.match(chip(), /Fix one flaky test/);
    await open("howler/loop-two");
    assert.match(el("chat-bar-back")?.textContent ?? "", /Back to Alpha/);
    await act(async () => el("chat-bar-back")!.click());
    await settle();
    assert.match(chip(), /Alpha/);
    assert.equal(el("chat-bar-back"), null);
    await open(RUN);
    await act(async () => ctl.navigate(0, `/threads?id=${encodeURIComponent(THREAD_B)}`));
    await settle();
    assert.match(chip(), /Bravo/);
    assert.equal(el("chat-bar-back"), null);
  });

  const loop = (id: string, title: string, at?: string, extra: Record<string, unknown> = {}) => ({
    id,
    title,
    domain: "wolfpack",
    wolf: "howler",
    loop: { repeat: "0 5 * * *", whenBusy: "wait", ifOffline: "skip", enabled: true, lastRun: at ? { at, status: "ok", summary: "" } : null },
    ...extra,
  });
  const tab = (name: string) => [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((t) => t.textContent?.startsWith(name));
  const loopRow = (id: string) => document.querySelector<HTMLElement>(`[data-loop="${id}"]`)!;
  const click = async (e: HTMLElement) => {
    await act(async () => e.click());
    await settle();
  };
  const today5 = () => `${new Date().toISOString().slice(0, 10)}T05:00:00Z`;

  it("the menu's Loops tab lists one row per loop of the wolf with its state, counts the waiting ones, and opens the latest run", async () => {
    subRows = [runRow(RUN)];
    loopRows = [
      loop("w-flaky", "Fix one flaky test", today5()),
      loop("w-daily", "Daily summary", today5()),
      loop("w-other", "Another wolf's", today5(), { wolf: "scout" }),
    ];
    loopRows.push(loop("w-daily-summary", "Weekly digest", today5()));
    needRows = [
      { key: "loop:w-flaky", kind: "loop", workId: "w-flaky", headline: "May I?", raisedAt: today5() },
      { key: "card:1", kind: "card", wolf: "howler", threadId: "howler/loop-w-daily-summary-r-1a2b-3c", headline: "Which?", raisedAt: today5() },
    ];
    loopRuns = {
      "w-flaky": [
        { runId: "r2", status: "skipped" },
        { runId: "r1", status: "ok", threadId: RUN },
      ],
    };
    await mount(THREAD_HASH);
    await click(q("chat-bar-chip") as HTMLElement);
    assert.equal(tab("Threads")?.getAttribute("aria-selected"), "true");
    assert.match(tab("Loops")?.textContent ?? "", /2 waiting/);
    await click(tab("Loops")!);
    assert.deepEqual(
      [...document.querySelectorAll("[data-loop]")].map((e) => e.getAttribute("data-loop")),
      ["w-flaky", "w-daily", "w-daily-summary"],
    );
    assert.match(loopRow("w-flaky").textContent ?? "", /1 waiting/);
    assert.match(loopRow("w-daily").textContent ?? "", /Today 5:00\s?am/);
    assert.match(loopRow("w-daily-summary").textContent ?? "", /1 waiting/);
    assert.match(q("den-all-runs")?.textContent ?? "", /All runs/);
    await click(loopRow("w-flaky"));
    assert.match(chip(), /Fix one flaky test/);
    assert.equal(q("den-sheet"), null);
  });

  it("a waiting loop opens the run that waits, not the latest one", async () => {
    subRows = [runRow(RUN), runRow("howler/loop-w-flaky-r-1a2b-3c")];
    loopRows = [loop("w-flaky", "Fix one flaky test", today5())];
    needRows = [
      { key: "card:1", kind: "card", wolf: "howler", threadId: "howler/loop-w-flaky-r-1a2b-3c", headline: "Which?", raisedAt: today5() },
      { key: "loop:w-flaky", kind: "loop", workId: "w-flaky", headline: "May I?", raisedAt: today5() },
    ];
    loopRuns = { "w-flaky": [{ runId: "r2", status: "ok", threadId: RUN }] };
    await mount(THREAD_HASH);
    await click(q("chat-bar-chip") as HTMLElement);
    await click(tab("Loops")!);
    await click(loopRow("w-flaky"));
    assert.match(mem.get("wolfpack:chatbar:attached-thread") ?? "", /howler\/loop-w-flaky-r-1a2b-3c/);
  });

  it("the menu opens on the Loops tab when the chat is on a run, marking that loop, even an older run", async () => {
    subRows = [runRow(RUN, { boundWorkItem: "w-flaky" })];
    loopRows = [loop("w-flaky", "Fix one flaky test", today5())];
    mem.set("wolfpack:chatbar:attached-thread", JSON.stringify({ wolf: "howler", slug: "loop-one", threadId: RUN }));
    await mount("#/work");
    await settle();
    await click(q("chat-bar-chip") as HTMLElement);
    assert.equal(tab("Loops")?.getAttribute("aria-selected"), "true");
    assert.equal(loopRow("w-flaky").getAttribute("aria-current"), "true");
  });

  it("a loop that never ran, or whose run thread is gone, leads to the Loops page", async () => {
    loopRows = [loop("w-new", "Never ran"), loop("w-gone", "Removed", today5())];
    loopRuns = { "w-gone": [{ runId: "r1", status: "ok", threadId: "howler/loop-gone" }] };
    for (const id of ["w-new", "w-gone"]) {
      await mount(THREAD_HASH);
      await click(q("chat-bar-chip") as HTMLElement);
      await click(tab("Loops")!);
      if (id === "w-new") assert.match(loopRow(id).textContent ?? "", /Not run yet/);
      await click(loopRow(id));
      assert.match(location.hash, /loops/);
      assert.match(mem.get("wolfpack:chatbar:attached-thread") ?? "", /howler\/a"/);
      await act(async () => unmountView());
      mem.clear();
      hist.state = null;
      document.body.innerHTML = "";
    }
  });

  it("a failed loops read keeps the thread list, shows no tabs and says so", async () => {
    loopRows = Object.assign(new Error("boom"), { status: 400 });
    await mount(THREAD_HASH);
    await click(q("chat-bar-chip") as HTMLElement);
    assert.ok(document.querySelector('[role="tab"]') === null);
    assert.ok(q("den-thread"));
    assert.match(q("den-loops-error")?.textContent ?? "", /load loops.*Retry/);
  });

  it("a closed thread keeps the bar read-only with the reason; Stop aborts the running turn and Reopen reopens it", async () => {
    rowA = { closed: true, closedReason: "Closed by you", status: "busy" };
    await mount(`#/threads?id=${encodeURIComponent(THREAD_A)}`);
    const notice = document.querySelector('[data-testid="chat-bar-closed"]');
    assert.match(notice?.textContent ?? "", /Closed by you/);
    assert.ok(document.querySelector('[data-testid="chat-bar-field"]') === null);
    await act(async () => (document.querySelector('[data-testid="chat-bar-closed-stop"]') as HTMLElement).click());
    await act(async () => (document.querySelector('[data-testid="chat-bar-closed-reopen"]') as HTMLElement).click());
    await settle();
    assert.deepEqual(calls, [`abort ${THREAD_A}`, `update ${THREAD_A} {"closed":false}`]);
  });

  const THREAD_HASH = `#/threads?id=${encodeURIComponent(THREAD_A)}`;
  const q = (id: string) => document.querySelector(`[data-testid="${id}"]`);
  const drag = (type: string, target: Element, files: boolean) => {
    const e = new window.Event(type, { bubbles: true, cancelable: true });
    const file = new window.File(["x"], "pic.png", { type: "image/png" });
    Object.defineProperty(e, "dataTransfer", { value: { types: files ? ["Files"] : ["text/plain"], files: files ? [file] : [] } });
    return act(async () => void target.dispatchEvent(e));
  };

  it("the header leads with the wolf mark (no dot) and the target sits in the right-hand group", async () => {
    await mount(THREAD_HASH);
    assert.ok(q("chat-bar-wolf-mark"));
    assert.equal(q("chat-bar-dot"), null);
    assert.ok(q("chat-bar-controls")?.querySelector('[data-testid="focus-thread"]'), "target is in the right group");
  });

  it("the switcher is its own menu card above the bar's card, and Escape closes it", async () => {
    await mount(THREAD_HASH);
    await act(async () => (document.querySelector('[data-testid="chat-bar-chip"]') as HTMLElement).click());
    await settle();
    const menu = document.querySelector('[data-testid="den-sheet"]')!;
    const lower = document.querySelector('[data-testid="chat-bar-lower"]')!;
    assert.ok(menu, "menu open");
    assert.equal(lower.contains(menu), false, "not inside the bar card");
    assert.ok(menu.compareDocumentPosition(lower) & 4, "menu comes before the bar card");
    assert.ok(document.querySelector('[data-testid="den-sheet-reveal"]') === null, "no collapsed-height wrapper");
    await act(
      async () =>
        void document.dispatchEvent(
          Object.assign(new (window as unknown as { Event: typeof Event }).Event("keydown", { bubbles: true, cancelable: true }), { key: "Escape" }),
        ),
    );
    assert.ok(document.querySelector('[data-testid="den-sheet"]') === null);
  });

  it("queues a message sent while busy when the thread's Steer is off, including right after toggling it off", async () => {
    rowA = { busy: true, status: "busy", kind: "home", settings: { tier: "main", autonomy: "ask", steer: false } };
    hubBusy = true;
    await mount(THREAD_HASH);
    const frame = () => document.querySelector('[data-testid="chat-bar-frame"]') as HTMLElement;
    const field = () => frame().querySelector('[data-testid="chat-bar-field"]') as HTMLTextAreaElement;
    await typeInto(field(), "second");
    await act(async () => void (frame().querySelector('[data-testid="chat-bar-send"]') as HTMLElement).click());
    await settle();
    assert.ok(calls.includes("whenBusy followUp"), "steer off queues");
    assert.ok(!calls.includes("whenBusy steer"));
    hubBusy = false;
  });

  it("the locate, settings and minimize controls share one button class and icon size, in a centred wrapper", async () => {
    await mount(THREAD_HASH);
    const btns = ["focus-thread", "chat-bar-settings", "chat-bar-minimize"].map((id) => q(id) as HTMLElement);
    assert.equal(new Set(btns.map((b) => b.className)).size, 1, "same button classes");
    assert.equal(new Set(btns.map((b) => /\bsize-\d+\b/.exec(b.querySelector("svg")!.getAttribute("class") ?? "")?.[0])).size, 1, "same icon classes");
    assert.match(btns[1]!.closest("div.relative")!.className, /\bflex\b.*\bitems-center\b|\bitems-center\b.*\bflex\b/);
  });

  it('a working bar has one shimmer, in the mark slot, and plain text beside "working…"; idle has none', async () => {
    await mount(THREAD_HASH);
    assert.equal(q("chat-bar-chip")!.querySelectorAll("[data-working]").length, 0);
    assert.ok(q("chat-bar-wolf-mark"));
    unmountView();
    rowA = { busy: true, status: "busy" };
    await mount(THREAD_HASH);
    const header = q("chat-bar-chip")!.parentElement!;
    assert.equal(header.querySelectorAll("[data-working]").length, 1, "one shimmer in the header");
    assert.ok(q("chat-bar-chip")!.querySelector("[data-working]"), "shimmer is the chip's leading mark");
    assert.equal(q("chat-bar-chip")!.querySelector("[data-testid=chat-bar-wolf-mark]") === null, true, "plain mark is replaced, not doubled");
    const working = q("chat-bar-working")!;
    assert.match(working.textContent ?? "", /working…/);
    assert.equal(working.querySelector("svg") === null, true, "no icon next to working…");
  });

  it("moves the Autonomy control from the bar into the cog popover, with no model tier row (the chip owns it)", async () => {
    await mount(THREAD_HASH);
    const bar = q("chat-bar")!;
    assert.ok(bar.querySelector('[aria-label="Model tier"]') === null);
    assert.ok(bar.querySelector('[aria-label="Auto-ship"]') === null);
    await act(async () => (q("chat-bar-settings") as HTMLElement).click());
    const menu = q("chat-bar-settings-menu")!;
    assert.ok(menu.querySelector('[aria-label="Model tier"]') === null);
    assert.deepEqual(
      Array.from(menu.querySelectorAll('[data-testid="bar-autonomy"] [role="radio"]')).map((b) => b.textContent),
      ["Ask me", "Auto-ship", "Hands-off"],
    );
  });

  it("opening the settings popover focuses the checked autonomy radio, not the first button", async () => {
    rowA = { settings: { tier: "main", autonomy: "hands-off" } };
    await mount(THREAD_HASH);
    // linkedom does not track focus: record what focus() is called on, the last call wins.
    let proto = Object.getPrototypeOf(document.body) as { focus: () => void };
    while (!Object.hasOwn(proto, "focus")) proto = Object.getPrototypeOf(proto) as { focus: () => void };
    const real = proto.focus;
    let last: HTMLElement | null = null;
    proto.focus = function (this: HTMLElement) {
      last = this;
    };
    try {
      await act(async () => (q("chat-bar-settings") as HTMLElement).click());
      await settle();
    } finally {
      proto.focus = real;
    }
    const focused = last as HTMLElement | null;
    assert.equal(focused?.getAttribute("role"), "radio");
    assert.equal(focused?.textContent, "Hands-off");
  });

  it("the autonomy radiogroup has one tab stop, arrows/Home/End move the selection, and the note is its description", async () => {
    rowA = { settings: { tier: "main", autoShip: true }, mergeTarget: "wolf/w1" }; // an older wolfd: boolean only
    await mount(THREAD_HASH);
    await act(async () => (q("chat-bar-settings") as HTMLElement).click());
    await settle();
    const group = q("bar-autonomy")!;
    const radios = () => Array.from(group.querySelectorAll<HTMLElement>('[role="radio"]'));
    const checked = () => radios().find((r) => r.getAttribute("aria-checked") === "true")?.textContent;
    assert.equal(checked(), "Auto-ship"); // autoShip:true reads as auto-ship, not hands-off
    assert.deepEqual(
      radios().map((r) => r.getAttribute("tabindex")),
      ["-1", "0", "-1"],
    );
    assert.equal(group.getAttribute("aria-describedby"), q("bar-autonomy-note")!.id);
    const key = (k: string) =>
      act(async () => {
        group.dispatchEvent(
          Object.assign(new (window as unknown as { Event: typeof Event }).Event("keydown", { bubbles: true, cancelable: true }), { key: k }),
        );
        await tick(10);
      });
    await key("ArrowRight");
    assert.equal(checked(), "Hands-off");
    assert.match(q("bar-autonomy-note")!.textContent ?? "", /into wolf\/w1 on green CI/);
    await key("ArrowRight"); // wraps
    assert.equal(checked(), "Ask me");
    await key("End");
    assert.equal(checked(), "Hands-off");
    await key("Home");
    assert.equal(checked(), "Ask me");
  });

  it("the home thread offers only Ask me and Auto-ship", async () => {
    rowA = { kind: "home", settings: { tier: "main", autonomy: "ask" } };
    await mount(THREAD_HASH);
    await act(async () => (q("chat-bar-settings") as HTMLElement).click());
    await settle();
    assert.deepEqual(
      Array.from(q("bar-autonomy")!.querySelectorAll('[role="radio"]')).map((b) => b.textContent),
      ["Ask me", "Auto-ship"],
    );
  });

  it("a file drag over the bar shows the drop overlay; leave and drop clear it; drop attaches; a non-file drag shows nothing", async () => {
    await mount(THREAD_HASH);
    const bar = q("chat-bar")!;
    await drag("dragenter", bar, false);
    assert.equal(q("chat-bar-drop-overlay"), null);
    await drag("dragenter", bar, true);
    assert.match(q("chat-bar-drop-overlay")?.textContent ?? "", /Drop to attach/);
    await drag("dragleave", bar, true);
    assert.equal(q("chat-bar-drop-overlay"), null);
    await drag("dragenter", bar, true);
    await drag("dragover", bar, true);
    await drag("drop", bar, true);
    await settle();
    assert.equal(q("chat-bar-drop-overlay"), null);
    assert.equal((bar.textContent ?? "").split("pic.png").length - 1, 1, "one dropped image is one chip");
  });

  it("one file dropped on the page area outside the bar is one chip, not two", async () => {
    await mount(THREAD_HASH);
    const bar = q("chat-bar")!;
    await drag("dragenter", document.body, true);
    await drag("dragover", document.body, true);
    await drag("drop", document.body, true);
    await settle();
    assert.equal((bar.textContent ?? "").split("pic.png").length - 1, 1);
  });

  it("crossing a child inside the bar keeps the drop overlay (leave events carry no relatedTarget in Safari)", async () => {
    await mount(THREAD_HASH);
    const bar = q("chat-bar")!;
    const child = bar.firstElementChild!;
    await drag("dragenter", bar, true);
    await drag("dragover", bar, true);
    await drag("dragenter", child, true);
    await drag("dragleave", bar, true);
    assert.match(q("chat-bar-drop-overlay")?.textContent ?? "", /Drop to attach/);
    await drag("dragleave", child, true);
    assert.equal(q("chat-bar-drop-overlay"), null);
  });
});

describe("the floating chat bar before its thread has loaded", () => {
  const WORK = `#/~p=${encodeURIComponent("/work")}`;
  const mountWith = async (list: () => Promise<unknown>) => {
    client = fakeClient();
    (client.threads as { list: unknown }).list = list;
    await mountView(view, { hash: WORK, api: client.api, prefs: client.prefs });
    await settle();
  };

  it("shows a loading bar on a non-thread page while the thread list is still loading", async () => {
    await mountWith(() => new Promise(() => {}));
    assert.equal(document.querySelectorAll('[data-testid="chat-bar-loading"]').length, 1);
    assert.match(document.querySelector('[data-testid="chat-bar-loading"]')!.textContent ?? "", /Loading chat/);
  });

  it("shows a plain error with Retry when loading fails, and Retry brings the normal bar", async () => {
    let fail = true;
    await mountWith(async () => {
      if (fail) throw new Error("hub down");
      return { items: rows() };
    });
    const err = document.querySelector('[data-testid="chat-bar-error"]');
    assert.ok(err, "error bar shown");
    const retry = [...err.querySelectorAll("button")].find((b) => b.textContent === "Retry")!;
    fail = false;
    await act(async () => void retry.click());
    await settle();
    assert.ok(document.querySelector('[data-testid="chat-bar-error"]') === null);
    assert.ok(document.querySelector('[data-testid="chat-bar-loading"]') === null);
    assert.equal(bars().length, 1);
  });
});

describe("switching from the bar", () => {
  const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const click = async (el: HTMLElement | null) => {
    await act(async () => el!.click());
    await settle();
  };
  const threadRow = (title: string) =>
    Array.from(document.querySelectorAll<HTMLElement>('[data-testid="den-thread"]')).find((e) => (e.textContent ?? "").includes(title)) ??
    assert.fail(`no ${title} row`);
  /** On `page`'s thread, attach the bar to Bravo through the one trigger. */
  async function onPageAttachedToBravo(page: string) {
    await mount(`#/threads?id=${encodeURIComponent(page)}`);
    assert.equal(q("thread-below"), null, "already attached");
    await click(q("chat-bar-chip"));
    await click(threadRow("Bravo"));
    assert.match(chip(), /Bravo/);
  }

  it("opens wolves and threads from one trigger", async () => {
    await mount(`#/threads?id=${encodeURIComponent(THREAD_A)}`);
    await click(q("chat-bar-chip"));
    assert.equal(document.querySelectorAll('[data-testid="chat-bar-chip"]').length, 1);
    assert.equal(q("wolf-menu"), null);
    assert.ok(q("den-sheet")!.querySelector('[data-testid="wolf-chip"][data-wolf="howler"]'));
    assert.ok(q("den-sheet")!.querySelector('[data-testid="den-thread"]'));
  });

  for (const wide of [true, false]) {
    it(`${wide ? "wide" : "phone"}: a thread page offers its thread to a chat attached elsewhere`, async () => {
      setWide(wide);
      const was = win.matchMedia;
      if (!wide) {
        win.matchMedia = (m: string) => ({ matches: /max-width:\s*767/.test(m), media: m, addEventListener() {}, removeEventListener() {} });
        globalThis.matchMedia = win.matchMedia as never;
      }
      try {
        await onPageAttachedToBravo(THREAD_A);
        assert.ok(q("focus-thread"), "the target button stays");
        await click(q("thread-below"));
        assert.match(chip(), /Alpha/);
        assert.equal(q("thread-below"), null);
      } finally {
        win.matchMedia = was;
        globalThis.matchMedia = was as never;
        setWide(true);
      }
    });
  }

  it("a running subagent's page offers it, the chat attaches to it and sends to it", async () => {
    subRows = [{ ...row("howler/sub-1", "Wire check"), kind: "subagent", parentThreadId: THREAD_A, state: "running" }];
    await onPageAttachedToBravo("howler/sub-1");
    await click(q("thread-below"));
    assert.match(chip(), /Wire check/);
    await typeInto(q("chat-bar-field") as HTMLTextAreaElement, "look again");
    await click(q("chat-bar-send"));
    assert.ok(calls.includes("submit look again"));
  });

  it("cannot switch while a send is in flight", async () => {
    await onPageAttachedToBravo(THREAD_A);
    holdSubmit = true;
    await typeInto(q("chat-bar-field") as HTMLTextAreaElement, "slow one");
    await click(q("chat-bar-send"));
    assert.equal((q("thread-below") as HTMLButtonElement).disabled, true);
    await click(q("chat-bar-chip"));
    assert.equal((q("den-sheet")!.querySelector('[data-testid="wolf-chip"]') as HTMLButtonElement).disabled, false, "browsing stays possible");
    assert.equal((threadRow("Alpha") as HTMLButtonElement).disabled, true);
  });

  const subRow = {
    ...row("howler/sub-1", "Wire check"),
    kind: "subagent",
    parentThreadId: THREAD_A,
    state: "running",
  };

  it("an attached subagent that finishes leaves no composer and no Reopen", async () => {
    subRows = [subRow];
    await onPageAttachedToBravo("howler/sub-1");
    // The list read that follows the attach already reports it finished.
    subRows = [{ ...subRow, state: "done", closed: true, closedReason: "Closed by you" }];
    await click(q("thread-below"));
    assert.equal(q("chat-bar-field") === null, true);
    assert.match(q("chat-bar-closed")!.textContent ?? "", /subagent has finished/);
    assert.equal(q("chat-bar-closed-reopen") === null, true);
  });

  it("a finished subagent's own page keeps the composer, so a message can resume it", async () => {
    subRows = [{ ...subRow, state: "done" }];
    await mount(`#/threads?id=${encodeURIComponent("howler/sub-1")}`);
    assert.equal(q("chat-bar-closed") === null, true);
    await typeInto(q("chat-bar-field") as HTMLTextAreaElement, "one more thing");
    await click(q("chat-bar-send"));
    assert.ok(calls.includes("submit one more thing"));
    assert.ok(calls.includes("submittedTo howler/sub-1"));
  });

  const storedOnWork = async (id: string, extra: Record<string, unknown>) => {
    subRows = [{ ...subRow, id, ...extra }];
    mem.set("wolfpack:chatbar:attached-thread", JSON.stringify({ wolf: "howler", slug: "x", threadId: id }));
    await mount("#/work");
    if (q("chat-bar-expand")) await click(q("chat-bar-expand"));
  };

  it("does not send while the read of an unlisted thread is pending", async () => {
    readById = () => new Promise<never>(() => {});
    await storedOnWork("howler/sub-1", { state: "done" });
    await typeInto(q("chat-bar-field") as HTMLTextAreaElement, "too early");
    assert.equal((q("chat-bar-send") as HTMLButtonElement).disabled, true);
    await click(q("chat-bar-send"));
    assert.ok(!calls.includes("submit too early"), calls.join());
  });

  it("keeps an unlisted thread attached and writable when its read fails without a 404", async () => {
    readById = async () => {
      throw Object.assign(new Error("refused"), { status: 403 });
    };
    await storedOnWork("howler/sub-1", { state: "done" });
    await typeInto(q("chat-bar-field") as HTMLTextAreaElement, "still here");
    await click(q("chat-bar-send"));
    assert.ok(calls.includes("submittedTo howler/sub-1"), calls.join());
  });

  it("says why an unlisted thread closed, from its read by id", async () => {
    await storedOnWork("howler/old", { kind: "feature", parentThreadId: undefined, archived: true, closed: true, closedReason: "Shipped last week" });
    assert.match(q("chat-bar-closed")!.textContent ?? "", /Shipped last week/);
  });

  it("drops an unlisted thread that a read by id says is not there", async () => {
    await mount(`#/threads?id=${encodeURIComponent("howler/gone")}`);
    assert.equal(q("chat-bar-chip") === null, true);
    assert.equal(q("chat-bar-field") === null, true);
  });

  it("a finished subagent is read-only once its page is left, though the bar still holds it", async () => {
    subRows = [{ ...subRow, state: "done" }];
    await mount(`#/threads?id=${encodeURIComponent("howler/sub-1")}`);
    assert.ok(q("chat-bar-field"));
    await act(async () => ctl.navigate(0, "/work"));
    await settle();
    await click(q("chat-bar-expand")); // leaving a thread page minimises the bar
    assert.equal(q("chat-bar-field") === null, true);
    assert.match(q("chat-bar-closed")!.textContent ?? "", /subagent has finished/);
  });

  it("a subagent has no composer settings in the gear", async () => {
    subRows = [subRow];
    await onPageAttachedToBravo("howler/sub-1");
    assert.ok(q("chat-bar-settings"));
    await click(q("thread-below"));
    assert.match(chip(), /Wire check/);
    assert.equal(q("chat-bar-settings") === null, true);
  });

  it("ends a running dictation before switching", async () => {
    const nav = globalThis.navigator;
    const nodeCustomEvent = globalThis.CustomEvent;
    Object.assign(globalThis, { CustomEvent: (window as unknown as { CustomEvent: unknown }).CustomEvent });
    Object.defineProperty(nav, "mediaDevices", { value: { getUserMedia: () => new Promise(() => {}) }, configurable: true });
    try {
      await onPageAttachedToBravo(THREAD_A);
      const press = (type: string) =>
        act(
          async () =>
            void document.body.dispatchEvent(
              Object.assign(new (window as unknown as { Event: typeof Event }).Event(type, { bubbles: true, cancelable: true }), {
                key: " ",
                code: "Space",
                repeat: false,
              }),
            ),
        );
      await press("keydown");
      await press("keyup");
      await settle();
      assert.ok(q("chat-bar-listening"), "a run is live");
      await click(q("thread-below"));
      assert.match(chip(), /Alpha/);
      assert.equal(q("chat-bar-listening"), null);
    } finally {
      delete (nav as unknown as Record<string, unknown>).mediaDevices;
      Object.assign(globalThis, { CustomEvent: nodeCustomEvent });
    }
  });

  it("finishes a dictation before a thread row switches, so the words stay in the thread they were spoken to", async () => {
    const nav = globalThis.navigator;
    const saved = {
      CustomEvent: globalThis.CustomEvent,
      WebSocket: globalThis.WebSocket,
      ctx: undefined as unknown,
    };
    const g = globalThis as unknown as Record<string, unknown>;
    let socket!: {
      onopen?: () => void;
      onmessage?: (e: { data: string }) => void;
      onclose?: (e: { code: number }) => void;
    };
    class Socket {
      onopen?: () => void;
      onmessage?: (e: { data: string }) => void;
      onclose?: (e: { code: number }) => void;
      constructor() {
        socket = this;
      }
      send() {}
      close() {}
    }
    class Ctx {
      state = "suspended";
      audioWorklet = { addModule: async () => {} };
      resume = async () => {};
      suspend = async () => {};
      createMediaStreamSource = () => ({ connect() {}, disconnect() {} });
    }
    class Node {
      port = { onmessage: null };
      connect() {}
      disconnect() {}
    }
    Object.assign(g, {
      CustomEvent: (window as unknown as { CustomEvent: unknown }).CustomEvent,
      WebSocket: Socket,
      AudioContext: Ctx,
      AudioWorkletNode: Node,
    });
    Object.defineProperty(nav, "mediaDevices", {
      value: {
        getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }),
      },
      configurable: true,
    });
    const field = () => (q("chat-bar-field") as HTMLTextAreaElement).value;
    try {
      await onPageAttachedToBravo(THREAD_A);
      await click(document.querySelector<HTMLElement>('[data-testid="dictation-toggle"]'));
      await act(async () => socket.onopen?.());
      await settle();
      await click(q("chat-bar-chip"));
      await click(threadRow("Alpha"));
      assert.match(chip(), /Bravo/, "not switched while the run is still finishing");
      await act(async () => {
        socket.onmessage?.({
          data: JSON.stringify({
            type: "Results",
            is_final: true,
            channel: { alternatives: [{ transcript: "carried words" }] },
          }),
        });
        socket.onclose?.({ code: 1000 });
      });
      await settle();
      assert.match(chip(), /Alpha/);
      assert.equal(field(), "");
      await click(q("chat-bar-chip"));
      await click(threadRow("Bravo"));
      assert.equal(field(), "carried words");
    } finally {
      delete (nav as unknown as Record<string, unknown>).mediaDevices;
      delete g.AudioContext;
      delete g.AudioWorkletNode;
      Object.assign(g, {
        CustomEvent: saved.CustomEvent,
        WebSocket: saved.WebSocket,
      });
    }
  });
});

describe("Answer on a Needs you card", () => {
  const ask = (callId: string, name: string) => ({
    callId,
    threadId: THREAD_A,
    raisedAt: "2026-12-03T09:00:00.000Z",
    card: { title: name, tool: "ask", paged: true, fields: [{ id: "a", kind: "single", label: name, options: [{ value: "x", label: "Pick X" }] }] },
  });
  const press = (el: Element | null | undefined) =>
    act(async () => {
      (el as HTMLElement).click();
      await tick(40);
    });
  const onBravo = async (cards: unknown[], minimized = false) => {
    mem.set("wolfpack:chatbar:attached-thread", JSON.stringify({ wolf: "howler", slug: "b", threadId: THREAD_B }));
    await mount(`#/~p=${route(THREAD_B)}~%2Fwork&r=0.5&o=1`, cards);
    await act(async () => ctl.focus(1));
    await settle();
    if (minimized) await press(document.querySelector('[data-testid="chat-bar-minimize"]'));
  };
  const open = async (callId: string) => {
    await act(async () => requestCard("howler", THREAD_A, callId));
    await settle();
    await settle();
  };
  const sheetCall = () => document.querySelector('[data-testid="ask-sheet"]')?.getAttribute("data-call-id");
  const state = () => bars()[0]!.getAttribute("data-state");

  it("opens an older questionnaire from a minimized chat, and after submit minimizes it on the thread it was on", async () => {
    await onBravo([ask("c1", "Older?"), ask("c2", "Newer?")], true);
    await open("c1");
    assert.match(chip(), /Alpha/);
    assert.equal(sheetCall(), "c1");
    await press(document.querySelector('[data-testid="ask-choices"] button, [data-testid="ask-choices"] input'));
    await press(document.querySelector('[data-testid="chat-bar-send"]'));
    await settle();
    assert.ok(
      calls.some((c) => c.startsWith("submitCard c1")),
      calls.join(),
    );
    assert.equal(state(), "minimized");
    await press(document.querySelector('[data-testid="chat-bar-expand"]'));
    assert.match(chip(), /Bravo/);
  });

  it("closing the questionnaire without answering goes back to the thread before", async () => {
    await onBravo([ask("c1", "Lamp?")]);
    await open("c1");
    await press(document.querySelector('[aria-label="Collapse the questions"]'));
    await settle();
    assert.match(chip(), /Bravo/);
    assert.equal(
      calls.some((c) => c.startsWith("submitCard")),
      false,
    );
  });

  it("shows a plain card the bar does not otherwise draw, and a held answer counts as submitted", async () => {
    const plain = { ...ask("p1", "x"), card: { title: "Two things", tool: "ask", fields: [{ id: "confirm", kind: "confirm", label: "Ship?" }] } };
    await onBravo([plain]);
    await open("p1");
    const card = document.querySelector('[data-testid="bar-card"]')!;
    assert.equal(card.getAttribute("data-call-id"), "p1");
    await press(button(card, /^Yes$/));
    await press(button(card, /^Answer$/));
    await settle();
    assert.ok(
      calls.some((c) => c.startsWith("answerCard p1")),
      calls.join(),
    );
    assert.match(chip(), /Bravo/);
  });

  it("says a card that is gone is gone, with a way back", async () => {
    await onBravo([]);
    await open("c1");
    const notice = document.querySelector('[data-testid="wanted-gone"]')!;
    assert.match(notice.textContent ?? "", /This question is gone/);
    assert.match(chip(), /Alpha/);
    await press(notice.querySelector("button"));
    await settle();
    assert.match(chip(), /Bravo/);
    assert.ok(document.querySelector('[data-testid="wanted-gone"]') === null);
  });

  it("calls nothing gone while the thread has not loaded", async () => {
    await onBravo([]);
    readById = () => new Promise<never>(() => {});
    await open("c1");
    assert.ok(document.querySelector('[data-testid="wanted-gone"]') === null);
  });

  it("on a phone shows the wanted questionnaire in the dock and a plain card in the full screen, and closing that goes back", async () => {
    setWide(false);
    const was = win.matchMedia;
    win.matchMedia = (q: string) => ({ matches: /max-width:\s*767/.test(q), media: q, addEventListener() {}, removeEventListener() {} });
    globalThis.matchMedia = win.matchMedia as never;
    try {
      const plain = { ...ask("p1", "x"), card: { title: "Two things", tool: "ask", fields: [{ id: "confirm", kind: "confirm", label: "Ship?" }] } };
      await onBravo([ask("c1", "Lamp?"), plain]);
      const stored = JSON.stringify([...mem]);
      await open("c1");
      assert.equal(sheetCall(), "c1");
      await open("p1");
      assert.equal(state(), "sheet");
      assert.equal(document.querySelector('[data-testid="bar-card"]')?.getAttribute("data-call-id"), "p1");
      await press(document.querySelector('[data-testid="bar-sheet-close"]'));
      await settle();
      assert.equal(state(), "minimized");
      assert.deepEqual(
        [...mem].filter(([k]) => /minimized/i.test(k)),
        (JSON.parse(stored) as [string, string][]).filter(([k]) => /minimized/i.test(k)),
        "the collapse is the phone's, not saved as the owner's",
      );
      await press(document.querySelector('[data-testid="chat-bar-expand"]'));
      assert.match(chip(), /Bravo/);
    } finally {
      win.matchMedia = was;
      globalThis.matchMedia = was as never;
      setWide(true);
    }
  });
});

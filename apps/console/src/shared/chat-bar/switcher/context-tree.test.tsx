/** Seam: the chat bar's thread rows section (src/shared/chat-bar/switcher/context-tree ContextTree) over AttachedThreadState: a wolf chooser on top, the chosen wolf's rows below in the sidebar's look, picking a row attaches. */
import { dom, setWide } from "../../../testing/dom.ts";
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";

const mem = new Map<string, string>();
const localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
};
const loc = { hash: "" };
const hist = { state: null as unknown, pushState() {}, replaceState() {} };
Object.assign(dom.window, { localStorage, location: loc, history: hist });

Object.assign(globalThis, { requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0), cancelAnimationFrame: (h: number) => clearTimeout(h) });

const { PaneProvider } = await import("../../panes/pane-context.tsx");
const { SystemsProvider } = await import("../../shell/systems-context.tsx");
const { AttachedThreadState, useAttachedThread } = await import("../attached-thread.tsx");
const { ContextTree } = await import("./context-tree.tsx");
type Systems = Parameters<typeof PaneProvider>[0]["systems"];
type Threads = Parameters<typeof AttachedThreadState>[0]["threads"];

const View = () => null;
const systems = [{ id: "thread", nav: [], routes: [{ id: "threads", path: "/threads", title: "Threads", view: View }] }] as unknown as Systems;
const wolves = [
  { name: "howler", status: "online", color: "red" },
  { name: "scout", status: "offline", color: "blue" },
];
const t = (id: string, title: string, extra: Record<string, unknown> = {}) => ({ id, title, kind: "feature", status: "idle", ...extra });
const threads = {
  howler: [
    t("howler/f1", "Feature one"),
    t("howler/f2", "Busy one", { status: "busy" }),
    t("howler/sub1", "Digging", { kind: "subagent", parentThreadId: "howler/f1", agent: "scout", state: "running" }),
    t("howler/home", "howler", { kind: "home" }),
  ],
  solo: [t("solo/home", "solo", { kind: "home" })],
  scout: [t("scout/home", "scout", { kind: "home" }), t("scout/g1", "Scout feature")],
} as unknown as Threads;

let api!: NonNullable<ReturnType<typeof useAttachedThread>>;
const Probe = () => ((api = useAttachedThread()!), null);
let root: Root | null = null;
let host: HTMLElement;
let closed = 0;
let render!: (next: { roster: Parameters<typeof AttachedThreadState>[0]["wolves"]; lists: Threads }) => void;
const picked: string[] = [];
beforeEach(() => setWide(true));
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  host?.remove();
});
const q = (sel: string) => Array.from(host.querySelectorAll<HTMLElement>(sel));
const rowTitles = () => q('[data-testid="den-thread"], [data-testid="den-subagent"]').map((e) => e.getAttribute("data-thread"));

async function mount({
  roster = wolves,
  canSwitch = true,
  wolf = "howler",
  items = [],
  lists = threads,
  wolvesOnly = false,
  loops,
}: {
  loops?: Parameters<typeof ContextTree>[0]["loops"];
  roster?: Parameters<typeof AttachedThreadState>[0]["wolves"];
  canSwitch?: boolean;
  wolf?: string;
  items?: Parameters<typeof ContextTree>[0]["items"];
  lists?: Threads;
  wolvesOnly?: boolean;
} = {}) {
  closed = 0;
  picked.length = 0;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  render = (next) =>
    root!.render(
      <SystemsProvider systems={systems} hidden={[]}>
        <PaneProvider systems={systems}>
          <AttachedThreadState wolves={next.roster} threads={next.lists} loaded reload={() => {}} storage={localStorage}>
            <Probe />
            <ContextTree
              wolf={wolf}
              items={items}
              onClose={() => void closed++}
              onLeave={() => {}}
              wolvesOnly={wolvesOnly}
              loops={loops}
              {...(canSwitch
                ? {
                    onAttach: async (r: { wolf: string; threadId: string }) => {
                      picked.push(r.threadId);
                      api.attach(r);
                    },
                  }
                : {})}
            />
          </AttachedThreadState>
        </PaneProvider>
      </SystemsProvider>,
    );
  await act(async () => render({ roster, lists }));
}

describe("the chat bar's wolf chooser and thread rows", () => {
  it("lists only the selected wolf's threads: no wolf pills, home first, a divider, then features", async () => {
    await mount();
    assert.equal(q('[data-testid="wolf-choice"], [data-testid="wolf-chooser"]').length, 0);
    assert.deepEqual(
      q('[data-testid="den-thread"]').map((e) => e.getAttribute("data-thread")),
      ["howler/home", "howler/f2", "howler/f1"],
    );
    assert.equal(q('[data-testid="den-divider"]').length, 1);
    assert.doesNotMatch(host.textContent ?? "", /Scout feature/);
  });

  for (const wide of [true, false]) {
    it(`shows one row per wolf (${wide ? "wide" : "phone"}): avatar and name, no header, no home label, a click attaches home`, async () => {
      setWide(wide);
      await mount();
      assert.equal(q('[data-testid="den-wolf"]').length, 0);
      assert.equal(q('[data-testid="den-threads"] [data-testid="wolf-avatar"]').length, 1);
      const row = q('[data-testid="den-thread"][data-kind="home"]')[0]!;
      assert.equal(row.textContent?.trim(), "howler");
      assert.equal(row.querySelector('[data-testid="wolf-avatar"]')?.getAttribute("data-wolf"), "howler");
      assert.doesNotMatch(host.textContent ?? "", /home|online/i);
      await act(async () => api.attach({ wolf: "howler", threadId: "howler/f1" }));
      await act(async () => row.click());
      assert.equal(api.attached?.threadId, "howler/home");
    });
  }

  it("names the eye by its thread and disables it while the thread has no visualizations", async () => {
    await mount();
    const eye = q('[data-testid="den-thread-viz"]')[0]!;
    assert.equal(eye.getAttribute("aria-label"), "Open visualizations of howler");
    assert.equal((eye as HTMLButtonElement).disabled, true);
  });

  it("puts each helper under its own parent thread, an unlisted parent's last, and the arrow keys follow that order", async () => {
    const sub = (id: string, parent: string) => t(id, "Digging", { kind: "subagent", parentThreadId: parent, agent: "scout" });
    await mount({
      lists: {
        howler: [...threads.howler!, sub("howler/lost", "howler/gone"), sub("howler/sub2", "howler/f2"), sub("howler/sub0", "howler/home")],
      } as unknown as Threads,
    });
    const order = ["howler/home", "howler/sub0", "howler/f2", "howler/sub2", "howler/f1", "howler/sub1", "howler/lost"];
    assert.deepEqual(rowTitles(), order);
    assert.match(q('[data-testid="den-subagent"]')[0]!.textContent ?? "", /Digging · scout/);
    let active: Element | null = q('[data-testid="den-thread"]')[0]!;
    for (const row of q('[data-testid="den-thread"], [data-testid="den-subagent"]')) row.focus = () => void (active = row);
    Object.defineProperty(document, "activeElement", { configurable: true, get: () => active });
    const walked = [active!.getAttribute("data-thread")];
    for (const _ of order.slice(1)) {
      await act(async () => {
        active!.dispatchEvent(Object.assign(new document.defaultView!.Event("keydown", { bubbles: true, cancelable: true }), { key: "ArrowDown" }));
      });
      walked.push(active!.getAttribute("data-thread"));
    }
    assert.deepEqual(walked, order);
  });

  it("leaves out failed helpers", async () => {
    const bad = t("howler/sub-bad", "Broke", { kind: "subagent", parentThreadId: "howler/f1", agent: "scout", state: "failed" });
    await mount({ lists: { howler: [...threads.howler!, bad] } as unknown as Threads });
    assert.ok(rowTitles().includes("howler/sub1"));
    assert.ok(!rowTitles().includes("howler/sub-bad"));
  });

  it("picking a row attaches the chat to it and closes; the eye stays on the row", async () => {
    await mount();
    assert.equal(q('[data-testid="den-thread-viz"]').length, 3);
    assert.equal(q('[data-testid="den-thread-open"]').length, 0, "no per-row open-page button");
    await act(async () => q('[data-testid="den-thread"][data-thread="howler/f1"]')[0]!.click());
    assert.equal(api.attached?.threadId, "howler/f1");
    assert.equal(closed, 1);
  });

  it("is a floating card (no collapsed-height wrapper) where only the home row leads with the wolf avatar and the attached row is marked", async () => {
    await mount();
    await act(async () => api.attach({ wolf: "howler", threadId: "howler/f1" }));
    assert.equal(q('[data-testid="den-sheet-reveal"]').length, 0);
    const lead = (id: string) => q(`[data-testid="den-thread"][data-thread="${id}"]`)[0]!.firstElementChild!;
    assert.equal(lead("howler/home").getAttribute("data-testid"), "wolf-avatar");
    assert.notEqual(lead("howler/f1").tagName.toLowerCase(), "svg");
    assert.equal(lead("howler/f2").tagName.toLowerCase(), "span");
    assert.ok(lead("howler/f2").querySelector("[data-working]") === null, "busy indicator is at the right, not leading");
    assert.deepEqual(
      q('[data-testid="den-threads"] [aria-current="true"]').map((e) => e.getAttribute("data-thread")),
      ["howler/f1"],
    );
  });
});

const chips = () => q('[data-testid="wolf-chip"]') as HTMLButtonElement[];
const chipNames = () => chips().map((r) => r.dataset.wolf);
const selected = () =>
  chips()
    .filter((r) => r.getAttribute("aria-selected") === "true")
    .map((r) => r.dataset.wolf);
const threadIds = () => q('[data-testid="den-thread"]').map((e) => e.getAttribute("data-thread"));
const pick = async (wolf: string) =>
  act(async () =>
    chips()
      .find((c) => c.dataset.wolf === wolf)!
      .click(),
  );

describe("the switcher panel's wolves row", () => {
  // A wolf on another machine: no colour and no home thread here. The librarian is never listed.
  const roster = [...wolves, { name: "remote", status: "offline" }, { name: "keeper", status: "online", librarian: true }];

  it("lists every non-librarian wolf with the attached one selected and offline ones labelled", async () => {
    await mount({ roster });
    assert.deepEqual(chipNames(), ["howler", "scout", "remote"]);
    assert.deepEqual(selected(), ["howler"]);
    assert.deepEqual(
      chips().map((r) => r.textContent),
      ["howler", "scoutoffline", "remoteoffline"],
    );
  });

  it("orders wolves by their latest thread activity, a busy one first, and wolves without a time last in roster order", async () => {
    const named = ["quiet", "old", "recent", "none", "working"].map((name) => ({ name, status: "online" }));
    const home = (name: string, extra: Record<string, unknown> = {}) => [t(`${name}/home`, name, { kind: "home", ...extra })];
    const lists = {
      quiet: home("quiet"),
      old: home("old", { lastActiveAt: "2026-01-01T00:00:00Z" }),
      recent: [...home("recent", { lastActiveAt: "2025-01-01T00:00:00Z" }), t("recent/f", "F", { lastActiveAt: "2026-02-01T00:00:00Z" })],
      none: home("none"),
      working: home("working", { status: "busy" }),
    } as unknown as Threads;
    await mount({ roster: named, wolf: "old", lists });
    assert.deepEqual(chipNames(), ["working", "recent", "old", "quiet", "none"]);
  });

  it("keeps its order while open, even when another wolf becomes active", async () => {
    await mount({ roster });
    const lists = { ...threads, scout: [t("scout/home", "scout", { kind: "home", status: "busy" })] } as unknown as Threads;
    await act(async () => render({ roster, lists }));
    assert.deepEqual(chipNames(), ["howler", "scout", "remote"]);
  });

  it("lists a picked wolf's threads below without moving the chat, then a thread pick attaches and closes", async () => {
    await mount({ roster });
    await pick("scout");
    assert.deepEqual(selected(), ["scout"]);
    assert.deepEqual(threadIds(), ["scout/home", "scout/g1"]);
    assert.deepEqual(picked, []);
    assert.equal(closed, 0);
    await act(async () => q('[data-testid="den-thread"][data-thread="scout/g1"]')[0]!.click());
    assert.deepEqual(picked, ["scout/g1"]);
    assert.equal(closed, 1);
  });

  it("falls back to the attached wolf when the browsed one leaves the roster", async () => {
    await mount();
    await act(async () => q('[data-testid="wolf-chip"][data-wolf="scout"]')[0]!.click());
    assert.deepEqual(rowTitles(), ["scout/home", "scout/g1"]);
    await act(async () => render({ roster: wolves.filter((w) => w.name !== "scout"), lists: { howler: threads.howler! } as Threads }));
    assert.equal(q('[data-testid="wolf-chip"][aria-selected="true"]')[0]?.getAttribute("data-wolf"), "howler");
    assert.ok(rowTitles().includes("howler/home"));
  });

  it("still browses wolves while switching is not possible", async () => {
    await mount({ canSwitch: false });
    await pick("scout");
    assert.deepEqual(threadIds(), ["scout/home", "scout/g1"]);
    assert.ok((q('[data-testid="den-thread"]') as HTMLButtonElement[]).every((b) => b.disabled));
  });

  it("goes straight to the picked wolf's home thread in visualization mode, with no thread rows", async () => {
    await mount({ roster, wolvesOnly: true });
    assert.equal(threadIds().length, 0);
    assert.equal(chips().find((c) => c.dataset.wolf === "remote")!.disabled, true, "no home thread to go to");
    await pick("scout");
    assert.deepEqual(picked, ["scout/home"]);
    assert.equal(closed, 1);
  });

  it("moves and selects with Left, Right, Home and End, goes down to the threads and back up to the selected wolf", async () => {
    await mount({ roster });
    // linkedom has no focus tracking: record what the handler focuses.
    let active: Element | null = null;
    const proto = Object.getPrototypeOf(chips()[0]!) as { focus?: () => void };
    const was = proto.focus;
    proto.focus = function (this: Element) {
      active = this;
    };
    Object.defineProperty(document, "activeElement", { configurable: true, get: () => active });
    const press = async (key: string) =>
      act(async () => {
        const e = Object.assign(new document.defaultView!.Event("keydown", { bubbles: true, cancelable: true }), { key });
        (active ?? q('[data-testid="den-sheet"]')[0]!).dispatchEvent(e);
      });
    const at = () => (active as HTMLElement | null)?.getAttribute("data-thread") ?? (active as HTMLElement | null)?.getAttribute("data-wolf");
    try {
      active = chips()[0]!;
      await press("ArrowRight");
      assert.deepEqual([at(), selected()], ["scout", ["scout"]]);
      await press("End");
      assert.deepEqual([at(), selected()], ["remote", ["remote"]]);
      await press("Home");
      await press("ArrowLeft");
      assert.deepEqual(selected(), ["remote"]);
      await press("Home");
      await press("ArrowRight");
      await press("ArrowDown");
      assert.equal(at(), "scout/home");
      await press("ArrowDown");
      assert.equal(at(), "scout/g1");
      await press("ArrowUp");
      await press("ArrowUp");
      assert.equal(at(), "scout");
      assert.deepEqual(picked, []);
    } finally {
      proto.focus = was;
    }
  });

  it("goes down from the wolves through the tabs to the rows of the open tab only, and back up", async () => {
    const loops = {
      items: [{ id: "w-loop", wolf: "howler", title: "Daily summary", working: false, waiting: false, queued: false }],
      timezone: "UTC",
      failed: false,
      retry: () => {},
      currentId: undefined,
      latest: async () => null,
    };
    await mount({ loops });
    let active: Element | null = null;
    const proto = Object.getPrototypeOf(chips()[0]!) as { focus?: () => void };
    const was = proto.focus;
    proto.focus = function (this: Element) {
      active = this;
    };
    Object.defineProperty(document, "activeElement", { configurable: true, get: () => active });
    const press = async (key: string) =>
      act(async () => {
        active!.dispatchEvent(Object.assign(new document.defaultView!.Event("keydown", { bubbles: true, cancelable: true }), { key }));
      });
    const at = () => {
      const e = active as HTMLElement;
      return e.getAttribute("role") === "tab" ? e.textContent : (e.getAttribute("data-loop") ?? e.getAttribute("data-thread") ?? e.getAttribute("data-wolf"));
    };
    try {
      active = chips()[0]!;
      await press("ArrowDown");
      assert.equal(at(), "Threads");
      await press("ArrowRight");
      assert.equal(at(), "Loops");
      await press("ArrowDown");
      assert.equal(at(), "w-loop");
      await press("ArrowUp");
      assert.equal(at(), "Loops");
      await press("ArrowUp");
      assert.equal(at(), "howler");
    } finally {
      proto.focus = was;
    }
  });

  it("shows no tabs for a wolf with no loops", async () => {
    const other = { id: "w-loop", wolf: "scout", title: "Daily summary", working: false, waiting: false, queued: false };
    await mount({ loops: { items: [other], timezone: "UTC", failed: false, retry: () => {}, currentId: undefined, latest: async () => null } });
    assert.equal(q('[role="tab"]').length, 0);
    assert.ok(threadIds().includes("howler/home"));
  });

  it("paints a wolf with no colour and no home thread the Settings colour", async () => {
    const { THREAD_COLORS } = await import("@wolfpack/protocol");
    const { wolfColorOf } = await import("../../wolf-color.ts");
    await mount({ roster });
    const mark = host.querySelector('[data-testid="wolf-list"] [data-testid="wolf-avatar"][data-wolf="remote"] > span') as HTMLElement;
    const settings = THREAD_COLORS[wolfColorOf({ name: "remote", color: undefined }, undefined)];
    assert.equal(settings, "#8bd17c");
    assert.equal(mark.style.background.toLowerCase(), settings);
  });
});

const card = {
  wolf: "howler",
  threadId: "howler/f1",
  threadTitle: "Feature one",
  slug: "f1",
  href: "#/threads?id=howler%2Ff1",
  callId: "c1",
  card: { tool: "ask", title: "Which lamp?", fields: [] },
  raisedAt: "2026-01-01T00:00:00Z",
} as unknown as Parameters<typeof ContextTree>[0]["items"][number];

describe("the switcher panel during a send", () => {
  it("blocks the thread rows, the card's Answer and the card link", async () => {
    await mount({ canSwitch: false, items: [card] });
    const before = api.attached?.threadId;
    assert.deepEqual(
      (q('[data-testid="den-thread"]') as HTMLButtonElement[]).map((b) => b.disabled),
      [true, true, true],
    );
    const answer = q('[aria-label="Answer Feature one"]')[0] as HTMLButtonElement;
    assert.equal(answer.disabled, true);
    await act(async () => q('[data-testid="den-row"] a')[0]!.click());
    assert.equal(api.attached?.threadId, before);
    assert.equal(closed, 0);
  });
});

describe("the threads section of a wolf with only a home thread", () => {
  const solo = [...wolves, { name: "solo", status: "online" }];
  const section = () => q('[data-testid="den-threads"]').length;
  const home = (extra: Record<string, unknown>) =>
    ({
      ...threads,
      solo: [t("solo/home", "solo", { kind: "home", ...extra })],
    }) as unknown as Threads;

  it("shows that one row", async () => {
    await mount({ roster: solo, wolf: "solo" });
    assert.deepEqual(threadIds(), ["solo/home"]);
  });

  it("stays while the home thread is working or waits on the owner", async () => {
    await mount({
      roster: solo,
      wolf: "solo",
      lists: home({ status: "busy" }),
    });
    assert.equal(section(), 1);
    assert.equal(q('[data-testid="den-thread"] [data-working]').length, 1);
    act(() => root!.unmount());
    host.remove();
    await mount({
      roster: solo,
      wolf: "solo",
      lists: home({ status: "needs-you" }),
    });
    assert.equal(q('[data-testid="den-thread-count"]').length, 1);
  });

  it("stays while the home thread has visualizations to open", async () => {
    mem.set("wolfpack:frames:solo/home", JSON.stringify([{ objectId: "o1", path: "a.html", label: "A", fullTitle: "A" }]));
    try {
      await mount({ roster: solo, wolf: "solo" });
      assert.equal((q('[data-testid="den-thread-viz"]')[0] as HTMLButtonElement).disabled, false);
    } finally {
      mem.delete("wolfpack:frames:solo/home");
    }
  });
});

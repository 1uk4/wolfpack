/** Seam: the chat bar's name row (src/shared/chat-bar/bar-head BarHead) over AttachedThreadState: the selected wolf's switcher pill and the "use the thread below" icon. */
import { dom, setWide } from "../../testing/dom.ts";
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
Object.assign(dom.window, { localStorage, location: { hash: "" }, history: { state: null, pushState() {}, replaceState() {} } });
Object.assign(globalThis, { requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0), cancelAnimationFrame: (h: number) => clearTimeout(h) });

const { PaneProvider } = await import("../panes/pane-context.tsx");
const { SystemsProvider } = await import("../shell/systems-context.tsx");
const { AttachedThreadState, useAttachedThread } = await import("./attached-thread.tsx");
const { BarHead } = await import("./bar-head.tsx");
type Systems = Parameters<typeof PaneProvider>[0]["systems"];
type Threads = Parameters<typeof AttachedThreadState>[0]["threads"];

const View = () => null;
const systems = [{ id: "thread", nav: [], routes: [{ id: "threads", path: "/threads", title: "Threads", view: View }] }] as unknown as Systems;
const wolves = [
  { name: "howler", status: "online", color: "red" },
  { name: "scout", status: "offline", color: "blue" },
];
const threads = {
  howler: [{ id: "howler/home", title: "howler", kind: "home", status: "idle" }],
  scout: [
    { id: "scout/g1", title: "Scout feature", kind: "feature", status: "idle" },
    { id: "scout/home", title: "scout", kind: "home", status: "idle" },
    {
      id: "scout/shut",
      title: "Shut",
      kind: "feature",
      status: "idle",
      closed: true,
    },
    ...["done", "failed", "stopped"].map((state) => ({
      id: `scout/${state}`,
      title: state,
      kind: "subagent",
      parentThreadId: "scout/g1",
      state,
    })),
  ],
} as unknown as Threads;

let api!: NonNullable<ReturnType<typeof useAttachedThread>>;
const Probe = () => ((api = useAttachedThread()!), null);
let root: Root | null = null;
let host: HTMLElement;
beforeEach(() => {
  setWide(true);
  mem.clear();
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  host?.remove();
});

async function mount(phone: boolean, title = "Feature one", roster: { name: string; status: string; color?: string }[] = wolves) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <SystemsProvider systems={systems} hidden={[]}>
        <PaneProvider systems={systems}>
          <AttachedThreadState wolves={roster} threads={threads} loaded reload={() => {}} storage={localStorage}>
            <Probe />
            <BarHead
              wolf="howler"
              title={title}
              working={false}
              listening={false}
              open={false}
              chipRef={() => {}}
              phone={phone}
              onToggle={() => {}}
              onAttach={(r) => api.attach(r)}
            >
              {null}
            </BarHead>
          </AttachedThreadState>
        </PaneProvider>
      </SystemsProvider>,
    ),
  );
}

describe("the chat bar's name row", () => {
  it("shows the wolf's name for the home thread, never the bare word home", async () => {
    await mount(false, "howler");
    assert.equal(host.querySelector('[data-testid="chat-bar-chip-title"]'), null, "wide: the name shows once");
    assert.equal(host.querySelector('[data-testid="chat-bar-chip"]')!.textContent, "howler");
    await mount(true, "howler");
    assert.equal(host.querySelector('[data-testid="chat-bar-chip-title"]')!.textContent, "howler");
  });

  const below = () => host.querySelector('[data-testid="thread-below"]') as HTMLElement | null;
  /** Mounts a second tree standing in for pages that show threads. */
  async function pages(shown: { id: string; active?: boolean }[]) {
    const { useAdvertiseThread } = await import("./switcher/thread-below.tsx");
    const Page = ({ id, active }: { id: string; active?: boolean }) => (useAdvertiseThread(id, active), null);
    const pageRoot = createRoot(document.createElement("div"));
    await act(async () => pageRoot.render(shown.map((p) => <Page key={p.id} {...p} />)));
    return () => act(async () => pageRoot.unmount());
  }

  it("offers the advertised thread until the chat targets it, and attaches on press", async () => {
    await mount(false);
    assert.equal(below(), null);
    const leave = await pages([{ id: "scout/g1" }]);
    await act(async () => below()!.click());
    assert.equal(api.attached?.threadId, "scout/g1");
    assert.equal(below(), null);
    await leave();
  });

  it("offers nothing for a hidden page, a closed or unlisted thread, a settled subagent, or once the page is gone", async () => {
    await mount(false);
    const hidden = await pages([
      { id: "scout/g1", active: false },
      { id: "scout/shut" },
      { id: "scout/unknown" },
      { id: "scout/done" },
      { id: "scout/failed" },
      { id: "scout/stopped" },
    ]);
    assert.equal(below() === null, true); // a boolean: diffing a DOM node on failure outlasts the test timeout
    await hidden();
    const leave = await pages([{ id: "scout/g1" }]);
    assert.ok(below() !== null);
    await leave();
    assert.equal(below(), null);
  });

  it("lists several threads by title, the wolf's name for a home thread", async () => {
    await mount(false);
    const leave = await pages([{ id: "scout/g1" }, { id: "scout/home" }]);
    await act(async () => {
      below()!.dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true }), { key: "Enter" }));
    });
    assert.deepEqual(
      [...document.querySelectorAll('[data-testid="thread-below-item"]')].map((i) => i.textContent),
      ["Scout feature", "scout"],
    );
    await leave();
  });

  it("on the phone the selected pill keeps just the thread title and takes the free space", async () => {
    await mount(true);
    assert.equal(host.querySelector('[data-testid="chat-bar-chip"]')!.textContent, "Feature one");
    assert.match(host.querySelector('[data-testid="chat-bar-chip"]')!.className, /flex-1/);
    assert.equal(host.querySelector('[data-testid="chat-bar-chip"]')!.nextElementSibling?.className.includes("flex-1"), false);
  });
});

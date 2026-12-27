/** Seam: the chat bar's name row (src/shared/chat-bar/bar-head BarHead) over AttachedThreadState: the selected wolf's switcher pill and the other wolves' chips, which go to that wolf's HOME thread. */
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
const remote = { name: "remote", status: "offline" }; // a wolf on another machine: no colour, no home thread here
const threads = {
  howler: [{ id: "howler/home", title: "howler", kind: "home", status: "idle" }],
  scout: [
    { id: "scout/g1", title: "Scout feature", kind: "feature", status: "idle" },
    { id: "scout/home", title: "scout", kind: "home", status: "idle" },
  ],
} as unknown as Threads;

let api!: NonNullable<ReturnType<typeof useAttachedThread>>;
const Probe = () => ((api = useAttachedThread()!), null);
let root: Root | null = null;
let host: HTMLElement;
beforeEach(() => setWide(true));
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
            <BarHead wolf="howler" title={title} working={false} listening={false} open={false} chipRef={() => {}} phone={phone} onToggle={() => {}}>
              {null}
            </BarHead>
          </AttachedThreadState>
        </PaneProvider>
      </SystemsProvider>,
    ),
  );
}

describe("the chat bar's name row", () => {
  it("paints a remote wolf with no colour and no home thread the Settings colour (wolfColorOf over `<name>/home`)", async () => {
    const { wolfColorOf } = await import("../wolf-color.ts");
    const { THREAD_COLORS } = await import("@wolfpack/protocol");
    await mount(false, "Feature one", [...wolves, remote]);
    const settingsHex = THREAD_COLORS[wolfColorOf({ name: "remote", color: undefined }, undefined)];
    const pill = host.querySelector('[data-testid="wolf-avatar"][data-wolf="remote"] > span') as HTMLElement;
    assert.equal(settingsHex, "#8bd17c");
    assert.equal(pill.style.background.toLowerCase(), settingsHex);
  });

  it("shows the wolf's name for the home thread, never the bare word home", async () => {
    await mount(false, "howler");
    assert.equal(host.querySelector('[data-testid="chat-bar-chip-title"]'), null, "wide: the name shows once");
    assert.equal(host.querySelector('[data-testid="chat-bar-chip"]')!.textContent, "howler");
    await mount(true, "howler");
    assert.equal(host.querySelector('[data-testid="chat-bar-chip-title"]')!.textContent, "howler");
  });

  it("shows the selected wolf as the switcher pill and another wolf's chip goes to that wolf's home thread", async () => {
    await mount(false);
    assert.match(host.querySelector('[data-testid="chat-bar-chip"]')!.textContent ?? "", /howler.*Feature one/);
    assert.equal(host.querySelectorAll('[data-testid="wolf-chip"]').length, 1);
    await act(async () => (host.querySelector('[data-testid="wolf-chip"][data-wolf="scout"]') as HTMLElement).click());
    assert.equal(api.attached?.threadId, "scout/home");
  });

  it("each other wolf's chip tooltip names that chip's own wolf", async () => {
    await mount(false, "Feature one", [...wolves, { name: "bear", status: "online", color: "green" }]);
    const title = (w: string) => host.querySelector(`[data-testid="wolf-chip"][data-wolf="${w}"]`)!.getAttribute("title");
    assert.equal(title("bear"), "bear: go to home thread");
    assert.equal(title("scout"), "scout: go to home thread");
  });

  it("on the phone the other wolves are avatar + dot only and the selected pill keeps just the thread title", async () => {
    await mount(true);
    const chip = host.querySelector('[data-testid="wolf-chip"]')!;
    assert.equal(chip.textContent, "");
    assert.equal(chip.querySelectorAll('[data-testid="wolf-dot"]').length, 1);
    assert.equal(host.querySelector('[data-testid="chat-bar-chip"]')!.textContent, "Feature one");
    assert.match(host.querySelector('[data-testid="chat-bar-chip"]')!.className, /flex-1/); // the pill takes the free space, no competing spacer
    assert.equal(host.querySelector('[data-testid="chat-bar-chip"]')!.nextElementSibling?.className.includes("flex-1"), false);
  });
});

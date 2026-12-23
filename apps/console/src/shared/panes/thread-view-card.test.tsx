/** Seam: the show_view card in a thread pane. A tap opens the work item or KB entry in the pane BESIDE; rendering the card never changes the layout. */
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
const loc = { hash: "" };
const hist = {
  state: null as unknown,
  pushState(s: unknown, _t: string, url: string) {
    hist.state = s;
    loc.hash = url;
  },
  replaceState(s: unknown, _t: string, url: string) {
    hist.state = s;
    loc.hash = url;
  },
};
Object.assign(dom.window, { localStorage, location: loc, history: hist });

const { PaneHost } = await import("./pane-host.tsx");
const { PaneProvider } = await import("./pane-context.tsx");
const { ViewCard } = await import("../../systems/thread/views/view-card.tsx");
type Systems = Parameters<typeof PaneHost>[0]["systems"];

const WorkCard = () => <ViewCard data={{ kind: "work", id: "work-wolfpack-AbC1234", title: "Fix the bar" }} />;
const KbCard = () => <ViewCard data={{ kind: "kb", id: "kb-wolfpack-x1" }} />;
const FrameCard = () => <ViewCard threadId="w/t" data={{ kind: "frame", id: "plans/a.html", title: "Plan" }} />;
const Blank = () => <p>blank</p>;
const systems = [
  {
    id: "thread",
    nav: [],
    routes: [
      { id: "chat", path: "/chat", title: "Chat", view: WorkCard },
      { id: "chat2", path: "/chat2", title: "Chat2", view: KbCard },
      { id: "chat3", path: "/chat3", title: "Chat3", view: FrameCard },
      { id: "work", path: "/work", title: "Work", view: Blank },
      { id: "entry", path: "/kb/entry", title: "Entry", view: Blank },
    ],
  },
] as unknown as Systems;

let root: Root | null = null;
let host: HTMLElement;
beforeEach(() => {
  mem.clear();
  loc.hash = "";
  hist.state = null;
  setWide(true);
});
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  host?.remove();
});

async function mount(hash: string): Promise<void> {
  loc.hash = hash;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <PaneProvider systems={systems}>
        <PaneHost systems={systems} />
      </PaneProvider>,
    );
  });
}
const click = (el: Element) =>
  act(async () => void el.dispatchEvent(Object.assign(new dom.window.Event("click", { bubbles: true, cancelable: true }), { button: 0 })));
const titles = () => [...host.querySelectorAll("h1")].map((h) => h.textContent);

describe("show_view card", () => {
  it("shows only a card until tapped: the layout is unchanged", async () => {
    await mount("#/chat");
    assert.match(host.textContent ?? "", /Opened Fix the bar/);
    assert.deepEqual(titles(), ["Chat"]);
  });

  it("a tap on a work card opens the item in the other pane and keeps the chat pane", async () => {
    await mount("#/chat");
    await click(host.querySelector('[data-testid="view-card"]')!);
    assert.deepEqual(titles(), ["Chat", "Work"]);
    assert.match(decodeURIComponent(loc.hash), /\/work\?id=work-wolfpack-AbC1234/);
  });

  it("a tap on a frame card with no viewer panel opens the thread page with the viewer on that frame", async () => {
    await mount("#/chat3");
    await click(host.querySelector('[data-testid="view-card"]')!);
    assert.equal(loc.hash, "#/threads?id=w%2Ft&view=frame%3Aplans%2Fa.html");
  });

  it("a tap on a KB card opens the entry in the other pane", async () => {
    await mount("#/chat2");
    await click(host.querySelector('[data-testid="view-card"]')!);
    assert.deepEqual(titles(), ["Chat2", "Entry"]);
  });
});

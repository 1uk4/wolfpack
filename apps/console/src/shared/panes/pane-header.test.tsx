/** Seam: src/shared/panes PaneHost rendered with the standard header: slots from the manifest decl and from usePaneHeader, empty slots, the phone menu, stable pane identity on swap. */
import { dom, setWide } from "../../testing/dom.ts";
import React, { act, useState } from "react";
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
const { usePaneHeader } = await import("./pane-header.tsx");
const { PanelHost } = await import("../panel-host.tsx");
type Systems = Parameters<typeof PaneHost>[0]["systems"];

function DeclView() {
  return <p>decl body</p>;
}
function HookView() {
  usePaneHeader({ status: <span>hook-status</span>, secondRow: <span>hook-row</span>, title: "Hooked" });
  return <p>hook body</p>;
}
let picked = 0;
function ItemsView() {
  usePaneHeader({ items: [{ id: "side", label: "Side panel", icon: () => <svg />, checked: true, onSelect: () => void (picked += 1) }] });
  return <p>items body</p>;
}
function RowCountPanel() {
  // Like Activity: the rows load after mount, so the panel re-renders and re-sets its header.
  const [n, setN] = useState(0);
  React.useEffect(() => setN(7335), []);
  usePaneHeader({ status: <span>{n} rows</span> });
  return <p>panel body</p>;
}
function ThreadWithPanelView() {
  usePaneHeader({ title: "My thread", status: <span>thread-status</span> });
  return (
    <PanelHost
      views={[{ id: "activity", label: "Activity", view: RowCountPanel }] as never}
      open
      scope={{}}
      onClose={() => {}}
      tab="activity"
      onTabChange={() => {}}
    />
  );
}
function OverrideView() {
  usePaneHeader({ status: <span>override-status</span> });
  return <p>override body</p>;
}
function Counter() {
  const [n, setN] = useState(0);
  return (
    <button type="button" aria-label="count" onClick={() => setN(n + 1)}>
      count:{n}
    </button>
  );
}
const Icon = () => <svg data-testid="route-icon" />;
const systems = [
  {
    id: "work",
    nav: [],
    routes: [
      {
        id: "decl",
        path: "/decl",
        title: "Decl",
        view: DeclView,
        icon: Icon,
        header: { status: () => <span>decl-status</span>, actions: () => <button type="button">decl-action</button>, secondRow: () => <span>decl-row</span> },
      },
      {
        id: "override",
        path: "/override",
        title: "Override",
        view: OverrideView,
        header: { status: () => <span>decl-status</span>, actions: () => <button type="button">decl-action</button> },
      },
      { id: "items", path: "/items", title: "Items", view: ItemsView },
      { id: "hook", path: "/hook", title: "Hook", view: HookView },
      { id: "withpanel", path: "/withpanel", title: "Threads", view: ThreadWithPanelView },
      { id: "plain", path: "/plain", title: "Plain", view: Counter },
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
/** A Radix menu trigger opens on Enter; anything else is clicked. The menu is portalled to the body, so queries look there. */
const click = (el: Element) =>
  act(
    async () =>
      void el.dispatchEvent(
        el.getAttribute("aria-haspopup") === "menu"
          ? Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Enter" })
          : Object.assign(new dom.window.Event("click", { bubbles: true, cancelable: true }), { button: 0 }),
      ),
  );
const text = () => document.body.textContent ?? "";
const slot = (name: string) => host.querySelector(`[data-slot="${name}"]`);
const button = (label: string) => document.body.querySelector(`[aria-label="${label}"]`)!;

describe("pane header", () => {
  it("fills status, actions and the second row from the manifest decl, with the route title and icon", async () => {
    await mount("#/decl");
    assert.equal(host.querySelector("h1")?.textContent, "Decl");
    assert.ok(host.querySelector('[data-testid="route-icon"]'));
    assert.equal(slot("status")?.textContent, "decl-status");
    assert.equal(slot("actions")?.textContent, "decl-action");
    assert.equal(slot("second-row")?.textContent, "decl-row");
  });

  it("a view's usePaneHeader sets slots and title, and wins over the decl per slot", async () => {
    await mount("#/hook");
    assert.equal(host.querySelector("h1")?.textContent, "Hooked");
    assert.equal(slot("status")?.textContent, "hook-status");
    assert.equal(slot("second-row")?.textContent, "hook-row");
    await act(async () => void (loc.hash = "#/override"));
    await act(async () => void dom.window.dispatchEvent(new dom.window.Event("hashchange")));
    assert.equal(slot("status")?.textContent, "override-status");
    assert.equal(slot("actions")?.textContent, "decl-action");
    assert.equal(host.querySelector("h1")?.textContent, "Override");
  });

  it("draws no slot containers for a view that fills none, and no pane controls for a lone pane", async () => {
    await mount("#/plain");
    assert.equal(slot("status"), null);
    assert.equal(slot("actions"), null);
    assert.equal(slot("second-row"), null);
    assert.equal(slot("controls"), null);
    assert.equal(button("Close pane"), null);
  });

  it("with two panes shows only the menu trigger; actions and pane controls live in the menu and fire", async () => {
    await mount("#/~p=%2Fdecl~%2Fplain&r=0.5&o=0");
    assert.equal(host.querySelector('[data-slot="controls"]'), null);
    assert.equal(slot("actions"), null);
    assert.equal(document.body.querySelector('button[aria-label="Close pane"]'), null);
    assert.equal(host.querySelectorAll('button[aria-label="Pane menu"]').length, 2);
    await click(host.querySelector('button[aria-label="Pane menu"]')!);
    assert.match(text(), /decl-action/);
    assert.equal(document.body.querySelectorAll('[role="menuitem"]').length, 4);
    assert.ok(document.body.querySelector('[role="separator"]'));
    await click(document.body.querySelector('[role="menuitem"][aria-label="Close pane"]')!);
    assert.equal(host.querySelectorAll("header").length, 1);
  });

  it("on a phone shows title and one status item, and moves actions and pane controls into a menu", async () => {
    setWide(false);
    await mount("#/~p=%2Fdecl~%2Fplain&r=0.5&o=0");
    assert.equal(host.querySelector("h1")?.textContent, "Decl");
    assert.equal(slot("status")?.textContent, "decl-status");
    assert.equal(slot("second-row"), null);
    assert.equal(slot("actions"), null);
    assert.equal(host.querySelector('button[aria-label="Close pane"]'), null);
    await click(button("Pane menu"));
    assert.match(text(), /decl-action/);
    assert.ok(button("Close pane"));
  });

  it("a lone pane keeps its action buttons inline and has no menu", async () => {
    await mount("#/~p=%2Fdecl");
    assert.equal(slot("actions")?.textContent, "decl-action");
    assert.equal(document.body.querySelector('button[aria-label="Pane menu"]'), null);
  });

  it("swapping panes keeps each view's local state", async () => {
    await mount("#/~p=%2Fplain~%2Fplain&r=0.5&o=0");
    const counters = () => [...host.querySelectorAll('button[aria-label="count"]')];
    await click(counters()[0]!);
    await click(counters()[0]!);
    assert.deepEqual(
      counters().map((c) => c.textContent),
      ["count:2", "count:0"],
    );
    await click(host.querySelectorAll('button[aria-label="Pane menu"]')[0]!);
    await click(button("Swap panes"));
    assert.deepEqual(
      counters().map((c) => c.textContent),
      ["count:0", "count:2"],
    );
  });

  it("a docked panel view cannot overwrite the pane header: the thread keeps its title and status", async () => {
    await mount("#/withpanel");
    assert.match(text(), /panel body/);
    assert.equal(host.querySelector("h1")?.textContent, "My thread");
    assert.equal(slot("status")?.textContent, "thread-status");
  });

  it("structured actions: an icon button on a lone pane, a labelled checked menu item with two panes", async () => {
    await mount("#/items");
    const b = button("Side panel");
    assert.equal(b.tagName, "BUTTON");
    assert.equal(b.getAttribute("aria-pressed"), "true");
    await act(async () => void root!.unmount());
    root = null;
    host.remove();
    picked = 0;
    await mount("#/~p=%2Fitems~%2Fplain&r=0.5&o=0");
    assert.equal(slot("actions"), null);
    await click(host.querySelector('button[aria-label="Pane menu"]')!);
    const item = document.body.querySelector('[role="menuitemcheckbox"]')!;
    assert.match(item.textContent ?? "", /Side panel/);
    assert.equal(item.getAttribute("aria-checked"), "true");
    await click(item);
    assert.equal(picked, 1);
  });
});

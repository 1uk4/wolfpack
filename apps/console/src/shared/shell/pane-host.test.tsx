/** Seam: src/shared/panes PaneProvider + PaneHost (rendered): links opening in the other pane, layout restore from the hash, close/full screen, the phone's single pane. */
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

const { PaneHost } = await import("../panes/pane-host.tsx");
const { PaneProvider } = await import("../panes/pane-context.tsx");
const { useHashQuery, openPane } = await import("./route-seam.ts");
type Systems = Parameters<typeof PaneHost>[0]["systems"];

function ThreadView() {
  const id = useHashQuery().get("id") ?? "none";
  return (
    <div>
      <span>thread:{id}</span>
      <a href="#/work?id=7">open work</a>
    </div>
  );
}
function WorkView() {
  const id = useHashQuery().get("id") ?? "none";
  return (
    <div>
      <span>work:{id}</span>
      <a href="#/work?id=8">next work</a>
    </div>
  );
}
/** A docked panel's rows: a KB entry and a work item, both opened beside the page (the drawer stays). */
function DrawerView() {
  return (
    <div>
      <span>drawer</span>
      <button type="button" onClick={() => openPane("/kb/entry?id=e1")}>
        entry
      </button>
      <button type="button" onClick={() => openPane("/work?id=9")}>
        item
      </button>
    </div>
  );
}
function EntryView() {
  return <span>entry:{useHashQuery().get("id")}</span>;
}
const systems = [
  {
    id: "knowledge",
    nav: [],
    routes: [
      { id: "kb", path: "/kb", title: "Knowledge", view: DrawerView },
      { id: "entry", path: "/kb/entry", title: "Entry", view: EntryView },
    ],
  },
  { id: "thread", nav: [], routes: [{ id: "threads", path: "/threads", title: "Threads", view: ThreadView }] },
  { id: "work", nav: [], routes: [{ id: "work", path: "/work", title: "Work", view: WorkView }] },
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
/** linkedom has no MouseEvent/KeyboardEvent: a plain Event with the fields React and the host read. */
const fire = (el: Element, type: string, extra: Record<string, unknown>) =>
  act(async () => void el.dispatchEvent(Object.assign(new dom.window.Event(type, { bubbles: true, cancelable: true }), extra)));
/** A Radix menu trigger opens on Enter; anything else is clicked. The menu is portalled to the body, so queries look there. */
const click = (el: Element) => (el.getAttribute("aria-haspopup") === "menu" ? fire(el, "keydown", { key: "Enter" }) : fire(el, "click", { button: 0 }));
const text = () => document.body.textContent ?? "";
const button = (label: string) => document.body.querySelector(`[aria-label="${label}"]`)!;

describe("pane host", () => {
  it("the Items / Workspaces header buttons swap the page inside the pane instead of opening a new one", async () => {
    const { GroupSwitch } = await import("./group-tabs.tsx");
    const { SystemsProvider } = await import("./systems-context.tsx");
    const view = (name: string, id: string) => () => (
      <div>
        <span>page:{name}</span>
        <GroupSwitch group="work" current={id} />
      </div>
    );
    const nav = (route: string, label: string) => [{ label, icon: () => null, route, group: "work" }];
    const sys = [
      { id: "work", nav: nav("work", "Work"), routes: [{ id: "work", path: "/work", title: "Work", view: view("items", "work") }] },
      {
        id: "workspaces",
        nav: nav("workspaces", "Workspaces"),
        routes: [{ id: "workspaces", path: "/workspaces", title: "Workspaces", view: view("workspaces", "workspaces") }],
      },
    ] as unknown as Systems;
    loc.hash = "#/work";
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <SystemsProvider systems={sys} hidden={[]}>
          <PaneProvider systems={sys}>
            <PaneHost systems={sys} />
          </PaneProvider>
        </SystemsProvider>,
      );
    });
    const ws = [...host.querySelectorAll("nav a")].find((a) => a.textContent === "Workspaces")!;
    await click(ws);
    assert.match(text(), /page:workspaces/);
    assert.doesNotMatch(text(), /page:items/);
    assert.equal(loc.hash, "#/workspaces");
    assert.equal(host.querySelectorAll("header[aria-label$=' pane']").length, 1);
  });

  it("a link to another system opens in a new pane beside it, a same-system link stays in its pane", async () => {
    await mount("#/threads?id=a");
    assert.match(text(), /thread:a/);
    await click(host.querySelector("a")!);
    assert.match(text(), /thread:a/);
    assert.match(text(), /work:7/);
    assert.equal(loc.hash, "#/~p=%2Fthreads%3Fid%3Da~%2Fwork%3Fid%3D7&r=0.5&o=1");
    await click(host.querySelectorAll("a")[1]!);
    assert.match(text(), /work:8/);
    assert.match(text(), /thread:a/);
    assert.doesNotMatch(text(), /work:7/);
  });

  it("openPane opens a KB entry or a work item in a new pane and leaves the opener showing, even for a same-system route", async () => {
    await mount("#/kb");
    await click([...host.querySelectorAll("button")].find((b) => b.textContent === "entry")!);
    assert.match(text(), /drawer/);
    assert.match(text(), /entry:e1/);
    act(() => root!.unmount());
    root = null;
    host.remove();
    await mount("#/kb");
    await click([...host.querySelectorAll("button")].find((b) => b.textContent === "item")!);
    assert.match(text(), /drawer/);
    assert.match(text(), /work:9/);
  });

  it("on desktop the host and every pane are height-bounded so each pane scrolls itself, not the page", async () => {
    for (const hash of ["#/threads?id=a", "#/~p=%2Fthreads%3Fid%3Da~%2Fwork%3Fid%3D7&r=0.5&o=0"]) {
      await mount(hash);
      assert.match(host.querySelector('[data-testid="pane-host"]')!.className, /\bmd:min-h-0\b/);
      for (const pane of host.querySelectorAll("section[data-pane]")) assert.match(pane.className, /\bmd:min-h-0\b.*\boverflow-y-auto\b/);
      act(() => root!.unmount());
      root = null;
      host.remove();
    }
  });

  it("restores both panes, the split and the focus from the hash after a reload", async () => {
    await mount("#/~p=%2Fthreads%3Fid%3Da~%2Fwork%3Fid%3D7&r=0.7&o=0");
    assert.match(text(), /thread:a/);
    assert.match(text(), /work:7/);
    assert.equal(host.querySelector('[role="separator"]')?.getAttribute("aria-valuenow"), "70");
    await fire(host.querySelector('[role="separator"]')!, "keydown", { key: "ArrowLeft" });
    assert.equal(host.querySelector('[role="separator"]')?.getAttribute("aria-valuenow"), "68");
  });

  it("full screen shows one pane and close leaves the other alone in the address", async () => {
    await mount("#/~p=%2Fthreads%3Fid%3Da~%2Fwork%3Fid%3D7&r=0.5&o=0");
    await click(host.querySelectorAll('button[aria-label="Pane menu"]')[0]!);
    await click(button("Full screen"));
    assert.match(text(), /thread:a/);
    assert.doesNotMatch(text(), /work:7/);
    await click(button("Pane menu"));
    await click(button("Show both panes"));
    assert.match(text(), /work:7/);
    await click(host.querySelectorAll('button[aria-label="Pane menu"]')[0]!);
    await click(button("Close pane"));
    assert.doesNotMatch(text(), /thread:a/);
    assert.match(text(), /work:7/);
    assert.equal(loc.hash, "#/work?id=7");
  });

  it("on a phone only the focused pane shows and Switch pane shows the other", async () => {
    setWide(false);
    await mount("#/~p=%2Fthreads%3Fid%3Da~%2Fwork%3Fid%3D7&r=0.5&o=0");
    assert.match(text(), /thread:a/);
    assert.doesNotMatch(text(), /work:7/);
    await click(button("Pane menu"));
    await click(button("Switch pane"));
    assert.match(text(), /work:7/);
    assert.doesNotMatch(text(), /thread:a/);
  });
  it("two panes share the width beside the divider: flex shares sum to one, with no percentage widths that overflow by the divider", async () => {
    await mount("#/~p=%2Fthreads%3Fid%3Dalpha~%2Fwork%3Fid%3Dbeta&r=0.7&o=0");
    const panes = [...host.querySelectorAll<HTMLElement>("section[data-pane]")];
    assert.equal(panes.length, 2);
    assert.deepEqual(
      panes.map((p) => p.style.width),
      ["", ""],
    );
    const grow = panes.map((p) => Number.parseFloat(/flex:\s*([\d.]+) 1 0%/.exec(p.getAttribute("style") ?? "")?.[1] ?? "x"));
    assert.ok(Math.abs(grow[0]! + grow[1]! - 1) < 1e-9);
    assert.ok(Math.abs(grow[0]! - 0.7) < 1e-9);
  });

  describe("dropping a sidebar route on the main area", () => {
    const dt = (type: string, value: string) => ({ dataTransfer: { types: [type], getData: (t: string) => (t === type ? value : ""), dropEffect: "none" } });
    const ROUTE = "application/x-wolfpack-route";
    const zone = (name: string) => host.querySelector(`[data-testid="drop-zone-${name}"]`);

    it("one pane: halves open the route on the dropped side; a wolf drag shows no zones", async () => {
      await mount("#/threads?id=a");
      await fire(host.querySelector('[data-testid="pane-host"]')!, "dragover", dt("application/x-wolfpack-wolf", "w"));
      assert.equal(zone("left"), null);
      await fire(host.querySelector('[data-testid="pane-host"]')!, "dragover", dt(ROUTE, "/work?id=3"));
      assert.ok(zone("left") && zone("right"));
      await fire(zone("left")!, "drop", dt(ROUTE, "/work?id=3"));
      assert.equal(loc.hash, "#/~p=%2Fwork%3Fid%3D3~%2Fthreads%3Fid%3Da&r=0.5&o=0");
      assert.equal(zone("left"), null);
    });
    it("two panes: dropping on a pane replaces that pane's route and keeps its back history", async () => {
      await mount("#/~p=%2Fthreads%3Fid%3Da~%2Fwork%3Fid%3D7&r=0.5&o=0");
      await fire(host.querySelector('[data-testid="pane-host"]')!, "dragover", dt(ROUTE, "/work?id=9"));
      await fire(zone("right")!, "drop", dt(ROUTE, "/work?id=9"));
      assert.match(text(), /thread:a/);
      assert.match(text(), /work:9/);
      assert.doesNotMatch(text(), /work:7/);
      await click(document.body.querySelectorAll('[aria-label="Back"]')[1]!);
      assert.match(text(), /work:7/);
    });
    it("full screen with two panes: the zone says Replace and replaces the shown pane", async () => {
      await mount("#/~p=%2Fthreads%3Fid%3Da~%2Fwork%3Fid%3D7&r=0.5&f=1&o=1");
      await fire(host.querySelector('[data-testid="pane-host"]')!, "dragover", dt(ROUTE, "/work?id=9"));
      assert.equal(zone("left"), null);
      assert.equal(zone("right")!.textContent, "Replace");
      await fire(zone("right")!, "drop", dt(ROUTE, "/work?id=9"));
      assert.match(text(), /work:9/);
      assert.doesNotMatch(text(), /work:7/);
    });
  });
});

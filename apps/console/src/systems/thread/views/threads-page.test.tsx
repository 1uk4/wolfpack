/** Seam: src/systems/thread/views (ThreadsRoute) at #/threads: the page shows the sidebar's wolf-grouped thread list. */
import { setWide } from "../../../testing/dom.ts";
import { mountView, text, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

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
Object.assign(window, { history: hist, localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });
const systems = [{ id: "thread", required: true, links: {}, nav: [], routes: [{ id: "threads", path: "/threads", title: "Threads" }] }] as never;

const { ThreadsRoute } = await import("./index.ts");
const { PaneProvider } = await import("../../../shared/panes/pane-context.tsx");
const { SystemsContext } = await import("../../../shared/slots.tsx");
const { SidebarFooter } = await import("../../pack/views/sidebar-footer.tsx");
const packSystems = [{ id: "pack", required: true, slots: { "sidebar.footer": SidebarFooter } }] as never;
const withFooter = (
  <SystemsContext.Provider value={packSystems}>
    <PaneProvider systems={systems}>
      <ThreadsRoute api={{} as never} hash="#/threads" />
    </PaneProvider>
  </SystemsContext.Provider>
);

const rows = [
  { id: "t1", wolf: "luna", kind: "home", title: "Luna home", status: "idle" },
  { id: "t2", wolf: "luna", kind: "feature", title: "Fix the relay", status: "needs-you" },
  { id: "t3", wolf: "luna", kind: "feature", title: "Old branch", status: "idle", closed: true },
  { id: "t4", wolf: "rex", kind: "home", title: "Rex home", status: "idle" },
];
const api = {
  threads: { list: async () => ({ items: rows }) },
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
afterEach(() => {
  unmountView();
  setWide(false);
});

describe("Threads page", () => {
  it("lists active threads grouped under their wolf, like the sidebar", async () => {
    const m = await mountView(
      <PaneProvider systems={systems}>
        <ThreadsRoute api={{} as never} hash="#/threads" />
      </PaneProvider>,
      { hash: "#/threads", api },
    );
    const titles = [...m.host.querySelectorAll("[data-testid=session-row]")].map((a) => text(a));
    assert.equal(titles.length, 3);
    assert.match(titles[1]!, /Fix the relay/);
    assert.equal(m.host.querySelectorAll("[data-testid=wolf-badge]").length, 2, "one header per wolf");
    assert.ok(!titles.some((r) => /Old branch/.test(r)));
  });

  it("shows the pack footer once at the end of the list", async () => {
    const m = await mountView(withFooter, { hash: "#/threads", api });
    assert.equal(m.host.querySelectorAll("[data-testid=sidebar-footer]").length, 1);
  });

  it("leaves the pack footer to the side sidebar at desktop width", async () => {
    setWide(true);
    const m = await mountView(withFooter, { hash: "#/threads", api });
    assert.equal(m.host.querySelectorAll("[data-testid=sidebar-footer]").length, 0);
  });

  it("fills the page width instead of a narrow centred column", async () => {
    const m = await mountView(
      <PaneProvider systems={systems}>
        <ThreadsRoute api={{} as never} hash="#/threads" />
      </PaneProvider>,
      { hash: "#/threads", api },
    );
    const cls = m.host.querySelector("[data-testid=sidebar-page]")!.className;
    assert.doesNotMatch(cls, /max-w-/);
    assert.doesNotMatch(cls, /mx-auto/);
  });
});

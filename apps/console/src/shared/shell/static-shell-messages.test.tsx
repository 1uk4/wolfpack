/** Seam: the static shell's real systems in PaneHost: #/messages (after redirects) renders the log, and the Threads · Messages switch of the Threads list and the log. */
import { setWide } from "../../testing/dom.ts";
import { location, mountView, text, unmountView } from "../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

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
Object.assign(window, { history: hist, localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } });

const { systems } = await import("../../../static-shell/systems.ts");
const { PaneHost } = await import("../panes/pane-host.tsx");
const { PaneProvider } = await import("../panes/pane-context.tsx");
const { SystemsProvider } = await import("./systems-context.tsx");
const { redirectLocation } = await import("./hash-redirects.ts");
const { sidebarNav, groupOfPath } = await import("./sidebar.tsx");

const api = {
  threads: { list: async () => ({ items: [{ id: "t1", wolf: "alpha", kind: "home", title: "Alpha home", status: "idle" }] }) },
  wolves: { list: async () => ({ items: [{ name: "alpha", state: "online" }] }) },
  needsYou: { list: async () => ({ items: [], counts: { total: 0 }, stale: [], next: null }) },
  messages: {
    list: async () => ({ messages: [{ id: "m1", from: "alpha", to: "beta", text: "hello beta", createdAt: "2026-12-20T10:00:00Z", status: "pending" }] }),
  },
};

/** Loads an address the way the app does: redirects first, then the panes. */
function open(address: string) {
  const hash = redirectLocation("/", "", address)?.slice(1) ?? address;
  return mountView(
    <SystemsProvider systems={systems} hidden={[]}>
      <PaneProvider systems={systems}>
        <PaneHost systems={systems} />
      </PaneProvider>
    </SystemsProvider>,
    { hash, api },
  );
}
const switchOf = (host: Element) =>
  [...host.querySelectorAll("nav[aria-label='threads pages'] a")].map((a) => [a.textContent, a.getAttribute("href"), a.getAttribute("aria-current")]);

afterEach(() => {
  unmountView();
  setWide(false);
});

describe("Messages in the Threads group", () => {
  it("#/messages renders the log, with the switch in the header and Messages current", async () => {
    const m = await open("#/messages");
    assert.match(text(m.host), /alpha → beta.*hello beta/s);
    assert.deepEqual(switchOf(m.host), [
      ["Threads", "#/threads", null],
      ["Messages", "#/messages", "page"],
    ]);
  });

  it("the Threads list shows the switch with Threads current", async () => {
    const m = await open("#/threads");
    assert.deepEqual(switchOf(m.host), [
      ["Threads", "#/threads", "page"],
      ["Messages", "#/messages", null],
    ]);
  });

  it("an open thread has no switch", async () => {
    const m = await open("#/threads?id=t1");
    assert.deepEqual(switchOf(m.host), []);
  });

  it("keeps one Threads entry in the nav, lit on #/messages", () => {
    assert.deepEqual(
      sidebarNav(systems)
        .filter((i) => i.group === "threads")
        .map((i) => [i.label, i.path]),
      [["Threads", "/threads"]],
    );
    assert.equal(groupOfPath(systems, "/messages"), "threads");
  });
});

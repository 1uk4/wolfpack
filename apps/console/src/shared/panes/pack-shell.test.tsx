/** Seam: the Pack page inside a pane (PaneHost with the standard header): the health summary goes to the header; Domains and This device are sections. work-wolfpack-6HekjhV */
import { location, mountView, text, unmountView } from "../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const mem = new Map<string, string>();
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
const matchMedia = (query: string) => ({ matches: /min-width:\s*768/.test(query), media: query, addEventListener() {}, removeEventListener() {} });
const win = globalThis.window as unknown as Record<string, unknown>;
Object.assign(win, {
  history: hist,
  matchMedia,
  localStorage: {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
  },
});
Object.assign(globalThis, { matchMedia });

const { PaneHost } = await import("./pane-host.tsx");
const { PaneProvider } = await import("./pane-context.tsx");
const { PackPage } = await import("../../systems/pack/views/index.tsx");
type Systems = Parameters<typeof PaneHost>[0]["systems"];
const systems = [{ id: "pack", nav: [], routes: [{ id: "pack", path: "/packview", title: "Pack", view: PackPage }] }] as unknown as Systems;

const health = (machines: unknown[], wolves: unknown[] = []) => ({ status: "degraded", at: 1, hub: { status: "ok" }, machines, wolves });
const api = (h: unknown) => ({
  pack: { health: async () => h },
  workspaces: { list: async () => ({ items: [{ id: "wolfpack", name: "wolfpack", label: "Wolfpack", revision: 1 }], next: null }) },
  machines: { list: async () => ({ revision: 1, etag: "e", machines: [] }) },
  presence: { get: async () => ({ machines: [], wolves: [], consoles: [], hub: {} }) },
});
const mount = (hash: string, h: unknown) =>
  mountView(
    <PaneProvider systems={systems}>
      <PaneHost systems={systems} />
    </PaneProvider>,
    { hash, api: api(h) },
  );

afterEach(() => {
  unmountView();
  mem.clear();
});

describe("Pack shell", () => {
  it("puts the pack's health summary in the pane header", async () => {
    const m = await mount(
      "#/packview",
      health([
        { id: "a", machine: "a", status: "degraded", reason: "slow", ageS: 1 },
        { id: "b", machine: "b", status: "ok", ageS: 1 },
      ]),
    );
    assert.match(m.host.querySelector("header")?.textContent ?? "", /1 needs attention/);
  });
  it("says a machine is offline when that is the only problem", async () => {
    const m = await mount("#/packview", health([{ id: "mac", machine: "mac", status: "down", reason: "offline", ageS: 99 }]));
    assert.match(m.host.querySelector("header")?.textContent ?? "", /mac offline/);
  });
  it("lists the hub's domains in the Domains section and links This device to settings", async () => {
    const d = await mount("#/packview?section=domains", health([]));
    assert.match(text(d.host), /Wolfpack/);
    assert.doesNotMatch(text(d.host), /not available yet/);
    unmountView();
    const t = await mount("#/packview?section=this-device", health([]));
    assert.ok(t.host.querySelector('a[href="#/settings"]'));
  });
});

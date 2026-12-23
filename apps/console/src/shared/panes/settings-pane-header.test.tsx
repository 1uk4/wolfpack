/** Seam: the Settings page inside a pane (PaneHost with the standard header): the pane header carries the title, and the view draws no second h1. */
import { location, mountView, unmountView } from "../../testing/mount-view.tsx";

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
const { SettingsPage } = await import("../../systems/settings/views/index.tsx");
const { SystemsProvider } = await import("../shell/systems-context.tsx");
const { default: settings } = await import("../../systems/settings/index.ts");
type Systems = Parameters<typeof PaneHost>[0]["systems"];

const systems = [{ id: "settings", nav: [], routes: [{ id: "settings", path: "/settings", title: "Settings", view: SettingsPage }] }] as unknown as Systems;

afterEach(() => {
  unmountView();
  mem.clear();
});

describe("Settings page in a pane header", () => {
  it("shows the title once, in the pane header, and draws no h1 of its own", async () => {
    const m = await mountView(
      <SystemsProvider systems={[settings]} hidden={[]}>
        <PaneProvider systems={systems}>
          <PaneHost systems={systems} />
        </PaneProvider>
      </SystemsProvider>,
      { hash: "#/settings", api: {} },
    );
    assert.equal(m.host.querySelectorAll("h1").length, 1);
    assert.equal(m.host.querySelector("header h1")?.textContent, "Settings");
  });
});

import { mountView, text, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const { SettingsPage } = await import("./index.tsx");
const { SystemsProvider } = await import("../../../shared/shell/systems-context.tsx");
const { default: settings } = await import("../index.ts");
const { PaneProvider } = await import("../../../shared/panes/pane-context.tsx");
const { location } = await import("../../../testing/mount-view.tsx");
const { defineSystem } = await import("../../../shared/manifest.ts");

afterEach(unmountView);

const tabbed = (id: "memory" | "usage", tabs: { id: string; label: string; order: number }[]) =>
  defineSystem({
    id,
    label: id,
    required: false,
    routes: [],
    links: {},
    nav: [],
    settingsTabs: tabs.map((t) => ({
      ...t,
      view: ({ embedded }: { embedded?: boolean }) => (
        <p>
          {t.id} view{embedded ? " embedded" : ""}
        </p>
      ),
    })),
  });
const fake = (id: "memory" | "usage", title: string, body: string) =>
  defineSystem({ id, label: id, required: false, routes: [], links: {}, nav: [], settings: [{ id: "main", title, order: 50, view: () => <p>{body}</p> }] });

const mount = (hash: string, hidden: ("memory" | "usage")[]) =>
  mountView(
    <SystemsProvider
      systems={[
        settings,
        tabbed("memory", [
          { id: "pack", label: "Machines", order: 10 },
          { id: "updates", label: "Updates", order: 20 },
          { id: "workspace", label: "Workspace", order: 40 },
        ]),
        tabbed("usage", [{ id: "usage", label: "Usage", order: 30 }]),
      ]}
      hidden={hidden}
    >
      <SettingsPage />
    </SystemsProvider>,
    { hash, api: {} },
  );

const sidebar = (m: { host: Element }) => text(m.host.querySelector("nav")!);

describe("settings shell", () => {
  it("lists the groups in order, Preferences last, and leaves out Usage when its system is off", async () => {
    assert.match(
      sidebar(await mount("#/settings", [])),
      /Pack.*Wolves.*How it works.*Connections.*Workspaces & domains.*Usage.*Preferences.*Appearance.*Keyboard.*Pane widths/,
    );
    unmountView();
    assert.doesNotMatch(sidebar(await mount("#/settings", ["usage"])), /Usage/);
  });

  it("opens the page named in ?page= with the system's view embedded", async () => {
    const m = await mount("#/settings?page=usage", []);
    assert.match(text(m.host), /usage view embedded/);
    assert.equal(m.host.querySelector('nav a[aria-current="page"]')?.textContent, "Usage");
  });

  it("opens a drill-in with a back chevron to its page, and old ?tab= links land on the new page", async () => {
    const m = await mount("#/settings?tab=updates", []);
    assert.match(text(m.host), /updates view embedded/);
    assert.equal(m.host.querySelector('a[aria-label="Back"]')?.getAttribute("href"), "#/settings?page=pack");
  });

  it("keeps other systems' sections reachable under Preferences", async () => {
    const m = await mountView(
      <SystemsProvider systems={[settings, fake("memory", "Memory options", "memory body")]} hidden={[]}>
        <SettingsPage />
      </SystemsProvider>,
      { hash: "#/settings?section=memory.main", api: {} },
    );
    assert.match(text(m.host), /memory body/);
  });
});

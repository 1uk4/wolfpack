import { mountView, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createContext, useContext } from "react";

const { SettingsActions } = await import("./settings-actions.tsx");
const { SettingsPage } = await import("../../settings/views/index.tsx");
const { SystemsProvider } = await import("../../../shared/shell/systems-context.tsx");
const { default: settings } = await import("../../settings/index.ts");
const { defineSystem } = await import("../../../shared/manifest.ts");

afterEach(unmountView);

const Name = createContext("");
function Tab() {
  const name = useContext(Name);
  return (
    <SettingsActions embedded>
      <button type="button">Retire {name}</button>
    </SettingsActions>
  );
}
const usage = defineSystem({
  id: "usage",
  label: "usage",
  required: false,
  routes: [],
  links: {},
  nav: [],
  settingsTabs: [{ id: "usage", label: "Usage", order: 30, view: Tab }],
});

describe("settings header actions", () => {
  it("puts each Settings page's actions in its own header when two are open", async () => {
    const m = await mountView(
      <SystemsProvider systems={[settings, usage]} hidden={[]}>
        {["one", "two"].map((n) => (
          <Name.Provider key={n} value={n}>
            <SettingsPage />
          </Name.Provider>
        ))}
      </SystemsProvider>,
      { hash: "#/settings?page=usage", api: {} },
    );
    assert.deepEqual(
      [...m.host.querySelectorAll("header")].map((h) => h.textContent),
      ["UsageRetire one", "UsageRetire two"],
    );
  });
});

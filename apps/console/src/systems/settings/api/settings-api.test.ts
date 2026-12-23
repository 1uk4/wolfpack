import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { saveAppearance, saveSettingsKey } = await import("./index.ts");

/** A prefs fake whose write lands a few microtask turns late, like a network PUT. */
function slowPrefs(initial: unknown) {
  const state = { value: initial };
  return {
    state,
    read: async () => ({ value: structuredClone(state.value), cached: false, asOf: "" }),
    write: async (_k: string, v: unknown) => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
      state.value = structuredClone(v);
    },
  };
}

describe("settings api", () => {
  it("two quick saves of different keys both survive (no lost update)", async () => {
    const prefs = slowPrefs({});
    await Promise.all([saveSettingsKey(prefs as never, "model", "m1"), saveAppearance(prefs as never, { mode: "dark" })]);
    assert.deepEqual(prefs.state.value, { model: "m1", appearance: { mode: "dark" } });
  });

  it("a failed save does not block the next one", async () => {
    const prefs = slowPrefs({});
    const bad = {
      ...prefs,
      write: async () => {
        throw new Error("offline");
      },
    };
    await assert.rejects(saveSettingsKey(bad as never, "a", 1), /offline/);
    await saveSettingsKey(prefs as never, "b", 2);
    assert.deepEqual(prefs.state.value, { b: 2 });
  });
});

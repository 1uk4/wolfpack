import { describe, expect, it } from "vitest";
import { ThreadSettingsSchema, ThreadSummarySchema, ThreadPatchSchema, autonomyOf, resolveThreadSettings } from "../../index.js";

const summary = (settings: unknown) => ({ id: "w/feature-x", wolf: "w", kind: "feature", title: "t", settings });

describe("thread autonomy on the wire", () => {
  it("parses an old payload (autoShip only) and reads it as ask or auto-ship, never hands-off", () => {
    const off = ThreadSummarySchema.parse(summary({ tier: "main", autoShip: false }));
    const on = ThreadSummarySchema.parse(summary({ tier: "main", autoShip: true }));
    expect(autonomyOf(off.settings)).toBe("ask");
    expect(autonomyOf(on.settings)).toBe("auto-ship");
    expect(autonomyOf(ThreadSettingsSchema.parse({ tier: "main" }))).toBe("ask");
  });

  it("parses a new payload; the level wins over autoShip and mergeTarget is optional", () => {
    const s = ThreadSummarySchema.parse({ ...summary({ tier: "main", autonomy: "hands-off", autoShip: true }), mergeTarget: "wolf/1uk4" });
    expect(autonomyOf(s.settings)).toBe("hands-off");
    expect(s.mergeTarget).toBe("wolf/1uk4");
    expect(ThreadSummarySchema.parse(summary({ tier: "main", autonomy: "ask" })).mergeTarget).toBeUndefined();
  });

  it("resolveThreadSettings sends autoShip beside the level (true for auto-ship and hands-off)", () => {
    expect(resolveThreadSettings({ tier: "main", autonomy: "hands-off" })).toMatchObject({ autonomy: "hands-off", autoShip: true });
    expect(resolveThreadSettings({ tier: "main", autoShip: false })).toMatchObject({ autonomy: "ask", autoShip: false });
  });

  it("accepts a PATCH of the old boolean alone", () => {
    expect(ThreadPatchSchema.safeParse({ autoShip: true }).success).toBe(true);
  });
});

/** Seam: src/systems/thread/model/thread-settings (createThreadSettings): optimistic model tier and autonomy writes with rollback of only the touched field. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createThreadSettings, sharedThreadSettings } from "./thread-settings.ts";

type Patch = { tier?: "main" | "smart" | "fast"; autonomy?: "ask" | "auto-ship" | "hands-off"; steer?: boolean };
function setup(update: (p: Patch) => Promise<unknown>) {
  const sent: Patch[] = [];
  const c = createThreadSettings({ tier: "main", autonomy: "ask" }, async (p) => {
    sent.push(p);
    return update(p);
  });
  return { c, sent };
}
const never = () => new Promise<never>(() => {});

describe("thread settings", () => {
  it("steer turns off at once, is sent as its own patch, and goes back when the wolf refuses", async () => {
    const { c, sent } = setup(async () => {
      throw new Error("no");
    });
    await c.change({ steer: false });
    assert.deepEqual(sent, [{ steer: false }]);
    assert.equal(c.get().steer, undefined);
  });

  it("shows the change at once and sends exactly that patch", () => {
    const { c, sent } = setup(never);
    void c.change({ tier: "smart" });
    assert.deepEqual(c.get(), { tier: "smart", autonomy: "ask", error: null });
    assert.deepEqual(sent, [{ tier: "smart" }]);
  });

  it("rolls back only the field it changed when the wolf refuses, and reports the error", async () => {
    const { c } = setup(async () => {
      throw new Error("no such tier");
    });
    await c.change({ autonomy: "auto-ship" });
    assert.deepEqual(c.get(), { tier: "main", autonomy: "ask", error: "no such tier" });
  });

  it("a failed change does not undo a later change to the other field", async () => {
    let fail!: (e: Error) => void;
    const { c } = setup((p) =>
      p.tier
        ? new Promise((_, rej) => {
            fail = rej;
          })
        : Promise.resolve({}),
    );
    const first = c.change({ tier: "fast" });
    await c.change({ autonomy: "auto-ship" });
    fail(new Error("refused"));
    await first;
    assert.deepEqual(c.get(), { tier: "main", autonomy: "auto-ship", error: "refused" });
  });

  it("takes the server's thread back in: a stale value from the page never beats a pending change", () => {
    const { c } = setup(never);
    void c.change({ autonomy: "auto-ship" });
    c.adopt({ tier: "fast", autonomy: "ask" });
    assert.deepEqual(c.get(), { tier: "fast", autonomy: "auto-ship", error: null });
  });

  it("the page and the bar share one controller per thread: a change in one reaches the other", () => {
    const a = sharedThreadSettings("t-share", { tier: "main", autonomy: "ask" }, never);
    const b = sharedThreadSettings("t-share", { tier: "main", autonomy: "ask" }, never);
    void a.change({ autonomy: "auto-ship" });
    assert.equal(b.get().autonomy, "auto-ship");
    b.adopt({ tier: "main", autonomy: "ask" });
    assert.equal(a.get().autonomy, "auto-ship");
    assert.equal(sharedThreadSettings("t-other", { tier: "main", autonomy: "ask" }, never).get().autonomy, "ask");
  });
});

describe("autonomyNote", () => {
  it("explains each level; hands-off names the real merge target and never stable", async () => {
    const { autonomyNote } = await import("./thread-settings.ts");
    assert.equal(autonomyNote("ask"), "Every task ship is confirmed on a card.");
    assert.equal(autonomyNote("auto-ship"), "Tasks ship without a card; PRs wait for you.");
    assert.equal(
      autonomyNote("hands-off", "wolf/1uk4"),
      "Tasks ship automatically, and the thread merges its own PRs into wolf/1uk4 on green CI. Never into stable.",
    );
  });
});

describe("writing the level to an older wolfd", () => {
  it("sends autoShip beside autonomy (true for auto-ship and hands-off, false for ask), and reads an old payload as ask or auto-ship", async () => {
    const sent: Record<string, unknown>[] = [];
    const c = createThreadSettings({ tier: "main", autonomy: "ask" }, async (p) => {
      sent.push(p as Record<string, unknown>);
    });
    await c.change({ autonomy: "hands-off" });
    await c.change({ autonomy: "ask" });
    await c.change({ tier: "fast" });
    assert.deepEqual(sent, [{ autonomy: "hands-off", autoShip: true }, { autonomy: "ask", autoShip: false }, { tier: "fast" }]);
    const { settingsValuesOf } = await import("./thread-settings.ts");
    assert.equal(settingsValuesOf({ tier: "main", autoShip: true }).autonomy, "auto-ship");
    assert.equal(settingsValuesOf({ tier: "main" }).autonomy, "ask");
  });

  it("retries once with autoShip only when an older peer rejects the autonomy key, and says Hands-off needs an update", async () => {
    const sent: Record<string, unknown>[] = [];
    const c = createThreadSettings({ tier: "main", autonomy: "ask" }, async (p) => {
      sent.push(p as Record<string, unknown>);
      if ("autonomy" in p) throw new Error('body: Unrecognized key: "autonomy"');
    });
    await c.change({ autonomy: "auto-ship" });
    assert.deepEqual(sent, [{ autonomy: "auto-ship", autoShip: true }, { autoShip: true }]);
    assert.deepEqual(c.get(), { tier: "main", autonomy: "auto-ship", error: null });
    await c.change({ autonomy: "hands-off" });
    assert.deepEqual(sent.slice(2), [{ autonomy: "hands-off", autoShip: true }, { autoShip: true }]);
    assert.equal(c.get().autonomy, "auto-ship");
    assert.match(c.get().error ?? "", /too old for Hands-off/);
  });
});

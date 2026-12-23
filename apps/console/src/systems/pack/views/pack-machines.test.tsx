import { button, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { act } from "react";

const { PackPage } = await import("./index.tsx");
const { HealthSection } = await import("./machines.tsx");
const { MachinesSection } = await import("./sections.tsx");
const { clearAllPendingUpdates } = await import("../pending-update.ts");
afterEach(() => {
  clearAllPendingUpdates();
  mock.timers.reset();
  unmountView();
});

function fakeApi(
  opts: {
    busy?: boolean;
    commands?: string[];
    state?: string | null;
    current?: string;
    available?: string | null;
    subscription?: Record<string, unknown>;
  } = {},
) {
  const calls = { updatesGet: 0, commands: [] as unknown[], healthGet: 0, machineUpdate: [] as unknown[], wolfRestart: [] as unknown[] };
  const api = {
    machines: {
      list: async () => ({ revision: 1, etag: "e", machines: [{ name: "acme", link: "online", channel: "stable", roles: ["worker", "hub"] }] }),
      update: async (a: unknown) => {
        calls.machineUpdate.push(a);
        return {};
      },
      command: async (a: { body: { kind: string; args?: { channel?: string; mode?: string; components?: unknown } } }) => {
        calls.commands.push(a);
        if (a.body.kind === "subscription.get")
          return { id: "c", ok: true, data: { exists: true, channel: "stable", mode: "button", components: {} }, ...opts.subscription };
        if (a.body.kind === "subscription.set")
          return {
            id: "c",
            ok: true,
            data: { channel: a.body.args!.channel, mode: a.body.args!.mode, components: (a.body.args as { components?: unknown }).components },
          };
        if (opts.busy && a.body.kind === "update.run") return { id: "c", ok: false, code: "update_busy", message: "an update is already running" };
        return { id: "c", ok: true };
      },
    },
    wolves: {
      list: async () => ({ items: [{ id: "alpha", name: "alpha", machine: "acme", state: "offline", status: "online" }], next: null }),
      restart: async (a: unknown) => {
        calls.wolfRestart.push(a);
        return {};
      },
    },
    presence: {
      get: async () => ({
        machines: [{ id: "acme", machine: "acme", link: "online", at: 1, ageS: 4, versions: { workerd: "0.1.5" }, entries: [] }],
        wolves: [],
        consoles: [],
        hub: {},
      }),
    },
    pack: {
      health: async () => {
        calls.healthGet++;
        return {
          status: "down",
          at: 1,
          hub: { status: "ok" },
          machines: [{ id: "acme", machine: "acme", status: "ok", ageS: 1 }],
          wolves: [{ name: "alpha", machine: "acme", status: "down", reason: "offline" }],
        };
      },
    },
    updates: {
      get: async () => {
        calls.updatesGet++;
        return {
          channel: "stable",
          checkedAt: null,
          outdated: false,
          components: [
            {
              name: "workerd",
              machine: "acme",
              channel: "stable",
              current: opts.current ?? "0.1.5",
              available: opts.available ?? null,
              notesUrl: null,
              state: opts.state ?? null,
              online: true,
              commands: opts.commands ?? ["wolves.restart", "update.run"],
            },
            {
              name: "wolfd",
              machine: "acme",
              channel: "stable",
              current: "0.1.5",
              available: null,
              notesUrl: null,
              state: null,
              online: true,
              commands: opts.commands ?? ["wolves.restart", "update.run"],
            },
          ],
        };
      },
    },
  };
  return { api, calls };
}

/** A machine card is folded until its header is opened. */
async function openAcme(host: HTMLElement): Promise<void> {
  await act(async () => {
    host.querySelector<HTMLButtonElement>("button[aria-label='Open acme']")!.click();
    await tick();
  });
}

describe("Pack machine cards", () => {
  it("a down wolf gets its own Restart, confirmed before it sends the command", async () => {
    const f = fakeApi();
    const m = await mountView(<PackPage />, { hash: "#/pack", api: f.api });
    await openAcme(m.host);
    assert.match(text(m.host), /alpha/);
    assert.match(text(m.host), /down/);
    await act(async () => {
      button(m.host, /^restart alpha$/i)!.click();
      await tick();
    });
    await act(async () => {
      button(m.host, /^confirm restart alpha$/i)!.click();
      await tick();
    });
    assert.deepEqual(f.calls.wolfRestart, [{ path: { name: "alpha" } }]);
  });

  it("a machine that did not advertise wolves.restart gets a hint instead of a Restart button", async () => {
    const m = await mountView(<PackPage />, { hash: "#/pack", api: fakeApi({ commands: [] }).api });
    await openAcme(m.host);
    assert.equal(button(m.host, /^restart alpha$/i), undefined);
    assert.match(text(m.host), /can't restart it from here/);
  });

  it("shows the machine's saved channel and saves a channel change to the machine's subscription (work-wolfpack-j5cXJoQ)", async () => {
    const f = fakeApi({ commands: ["update.run", "subscription.get", "subscription.set"] });
    const m = await mountView(<PackPage />, { hash: "#/pack", api: f.api });
    await openAcme(m.host);
    await act(async () => {
      await tick();
    });
    const select = m.host.querySelector("select[aria-label='Update channel for acme']") as HTMLSelectElement;
    assert.equal(select.value, "stable");
    await act(async () => {
      Object.defineProperty(select, "value", { value: "main", configurable: true });
      select.dispatchEvent(new window.Event("change", { bubbles: true }));
      await tick();
    });
    const sets = f.calls.commands.filter((c) => (c as { body: { kind: string } }).body.kind === "subscription.set");
    assert.deepEqual(sets, [{ path: { id: "acme" }, body: { kind: "subscription.set", args: { channel: "main", mode: "button" } } }]);
    assert.deepEqual(f.calls.machineUpdate, []);
    assert.match(text(m.host), /Saved: main/);
  });

  it("sets a component's update mode with Off / Ask / Auto, Set all skips wolfd's Auto, and arrow keys only move focus (work-wolfpack-hJbIHlX)", async () => {
    const f = fakeApi({ commands: ["update.run", "subscription.get", "subscription.set"] });
    const m = await mountView(<PackPage />, { hash: "#/pack", api: f.api });
    await openAcme(m.host);
    await act(async () => {
      await tick();
    });
    const radio = (group: string, mode: string) =>
      m.host.querySelector<HTMLElement>(`[role=radiogroup][aria-label^='Update mode for ${group}'] [data-mode=${mode}]`);
    assert.equal(radio("wolfd", "auto"), null); // wolfd is never auto
    assert.match(text(m.host), /Never auto-updated: restarts running wolves/);
    await act(async () => {
      radio("workerd", "auto")!.click();
      await tick();
    });
    await act(async () => {
      radio("Set all", "auto")!.click();
      await tick();
    });
    await act(async () => {
      const ev = new window.Event("keydown", { bubbles: true, cancelable: true });
      Object.defineProperty(ev, "key", { value: "ArrowRight" });
      radio("workerd", "auto")!.dispatchEvent(ev);
      await tick();
    }); // moves focus only: no save
    const args = f.calls.commands
      .filter((c) => (c as { body: { kind: string } }).body.kind === "subscription.set")
      .map((c) => (c as { body: { args: unknown } }).body.args);
    assert.deepEqual(args, [
      { channel: "stable", mode: "button", components: { workerd: "auto" } },
      { channel: "stable", mode: "button", components: { console: "auto", hubd: "auto", workerd: "auto", wolfd: "button" } },
    ]);
  });

  it("a machine running wolfd gets a wolfd row without Auto, and the hub host also gets console and hubd rows, with Set all marked mixed when rows differ", async () => {
    const f = fakeApi({
      commands: ["update.run", "subscription.get", "subscription.set"],
      subscription: { data: { exists: true, channel: "stable", mode: "button", components: { workerd: "off" } } },
    });
    const m = await mountView(<PackPage />, { hash: "#/pack", api: f.api });
    await openAcme(m.host);
    await act(async () => {
      await tick();
    });
    const groups = [...m.host.querySelectorAll("[role=radiogroup]")].map((g) => g.getAttribute("aria-label"));
    assert.deepEqual(groups, [
      "Update mode for Set all (mixed)",
      "Update mode for console",
      "Update mode for hubd",
      "Update mode for wolfd",
      "Update mode for workerd",
    ]);
    const wolfd = m.host.querySelector("[role=radiogroup][aria-label='Update mode for wolfd']")!;
    assert.deepEqual(
      [...wolfd.querySelectorAll("[role=radio]")].map((b) => b.getAttribute("data-mode")),
      ["off", "button"],
    );
  });

  it("the subscription demo flag is read in dev and ignored in production builds", async () => {
    const { subscriptionDemoOn } = await import("../../../shared/app/subscription-demo.ts");
    const g = globalThis as { localStorage?: unknown };
    const prevStore = g.localStorage;
    g.localStorage = { getItem: (k: string) => (k === "wolfpack.dev.subscriptionDemo" ? "1" : null) };
    const env = process.env as Record<string, string | undefined>;
    const prev = env.NODE_ENV;
    try {
      env.NODE_ENV = "development";
      assert.equal(subscriptionDemoOn(), true);
      env.NODE_ENV = "production";
      assert.equal(subscriptionDemoOn(), false);
    } finally {
      env.NODE_ENV = prev;
      g.localStorage = prevStore;
    }
  });

  it("an older worker (no components in subscription.get) gets a read-only line instead of the per-part control", async () => {
    const f = fakeApi({
      commands: ["update.run", "subscription.get", "subscription.set"],
      subscription: { data: { exists: true, channel: "stable", mode: "button" } },
    });
    const m = await mountView(<PackPage />, { hash: "#/pack", api: f.api });
    await openAcme(m.host);
    await act(async () => {
      await tick();
    });
    assert.equal(m.host.querySelector("[role=radiogroup]"), null);
    assert.match(text(m.host), /Per-part modes need a newer worker on this machine/);
  });

  it("says updates are not managed, with no channel control, on a machine without an updater", async () => {
    const f = fakeApi({
      commands: ["update.run", "subscription.get", "subscription.set"],
      subscription: { ok: false, code: "not_managed", message: "updates are not managed on this machine", data: undefined },
    });
    const m = await mountView(<PackPage />, { hash: "#/pack", api: f.api });
    await openAcme(m.host);
    await act(async () => {
      await tick();
    });
    assert.equal(m.host.querySelector("select[aria-label='Update channel for acme']"), null);
    assert.match(text(m.host), /Updates are not managed on this machine/);
  });

  it("the Health section reads the health again on its refresh interval", async () => {
    const f = fakeApi();
    await mountView(<HealthSection pollMs={20} />, { hash: "#/pack?section=health", api: f.api });
    await act(async () => {
      await tick(120);
    });
    assert.ok(f.calls.healthGet >= 3);
  });

  it("Check now reads the update manifest again and reports from the fresh answer", async () => {
    const f = fakeApi();
    const m = await mountView(<PackPage />, { hash: "#/pack", api: f.api });
    await openAcme(m.host);
    const before = f.calls.updatesGet;
    await act(async () => {
      button(m.host, /^check now$/i)!.click();
      await tick();
    });
    assert.ok(f.calls.updatesGet > before);
    assert.match(text(m.host), /already up to date/i);
  });

  it("a failed update on a machine offers Retry, which sends update.run with clearFailed", async () => {
    const f = fakeApi({ state: "failed", available: "0.1.6" });
    const m = await mountView(<PackPage />, { hash: "#/pack", api: f.api });
    await openAcme(m.host);
    await act(async () => {
      button(m.host, /^retry$/i)!.click();
      await tick();
    });
    await act(async () => {
      button(m.host, /^confirm retry$/i)?.click();
      await tick();
    });
    assert.deepEqual(f.calls.commands, [{ path: { id: "acme" }, body: { kind: "update.run", args: { component: "workerd", clearFailed: true } } }]);
  });

  it("lists the Hub row as running on the machine card", async () => {
    const m = await mountView(<PackPage />, { hash: "#/pack", api: fakeApi().api });
    await openAcme(m.host);
    assert.match(text(m.host), /Hub\s*running/);
  });

  it("the Mac app block checks for updates through the desktop bridge and shows its answer", async () => {
    let asked = 0;
    (window as unknown as { wolfpack: unknown }).wolfpack = {
      platform: "darwin",
      checkForUpdates: async () => {
        asked++;
        return { ok: true, note: "Wolfpack is current." };
      },
    };
    try {
      const m = await mountView(<PackPage />, { hash: "#/pack", api: fakeApi().api });
      assert.match(text(m.host), /Updates install by themselves/);
      await act(async () => {
        m.host.querySelector<HTMLButtonElement>("[data-testid='machine-app-check']")!.click();
        await tick();
      });
      assert.equal(asked, 1);
      assert.match(text(m.host), /Wolfpack is current\./);
    } finally {
      delete (window as unknown as { wolfpack?: unknown }).wolfpack;
    }
  });

  it("reads the updates again on a short interval while a machine is installing", async () => {
    const f = fakeApi({ state: "installing" });
    await mountView(<MachinesSection updatePollMs={20} />, { hash: "#/pack", api: f.api });
    await act(async () => {
      await tick(150);
    });
    assert.ok(f.calls.updatesGet >= 3);
  });

  it("a machine whose updater is running shows Updating… with a spinner on its folded row and locks Update (work-wolfpack-Wbo2sx0)", async () => {
    const m = await mountView(<PackPage />, { hash: "#/pack", api: fakeApi({ state: "installing", available: "0.1.6" }).api });
    const chip = m.host.querySelector("[data-testid='machine-updating-acme']");
    assert.match(chip?.textContent ?? "", /Updating…/);
    assert.ok(chip?.querySelector("[data-spinner]"));
    await openAcme(m.host);
    assert.equal(button(m.host, /^update\b/i)?.disabled ?? true, true);
    assert.equal(m.host.querySelector("[data-testid='machine-updating-acme']") !== null, true);
  });

  it("an already-running answer to Update now is not a red error: the row keeps reading Updating… (work-wolfpack-Wbo2sx0)", async () => {
    const f = fakeApi({ busy: true, available: "0.1.6" });
    const m = await mountView(<PackPage />, { hash: "#/pack", api: f.api });
    await openAcme(m.host);
    await act(async () => {
      button(m.host, /^update all|^update workerd/i)!.click();
      await tick();
    });
    await act(async () => {
      button(m.host, /^confirm update/i)!.click();
      await tick();
    });
    assert.equal(m.host.querySelector("[role='alert']"), null);
    assert.equal(f.calls.commands.length > 0, true);
    assert.doesNotMatch(text(m.host), /already running on that machine/);
  });

  /** Opens the card, clicks Update for workerd and confirms. */
  async function clickUpdate(host: HTMLElement): Promise<void> {
    await openAcme(host);
    await act(async () => {
      button(host, /^update workerd/i)!.click();
      await tick();
    });
    await act(async () => {
      button(host, /^confirm update/i)!.click();
      await tick();
    });
  }
  const chip = (host: HTMLElement) => host.querySelector("[data-testid='machine-updating-acme']");

  it("an accepted Update shows Updating… at once, locks the buttons and reads the updates on the fast interval (work-wolfpack-Wbo2sx0)", async () => {
    const f = fakeApi({ available: "0.1.6" });
    const m = await mountView(<PackPage />, { hash: "#/pack", api: f.api });
    assert.equal(chip(m.host), null);
    await clickUpdate(m.host);
    assert.match(chip(m.host)?.textContent ?? "", /Updating…/);
    assert.equal(button(m.host, /^update workerd/i)?.disabled ?? true, true);
    const before = f.calls.updatesGet;
    await act(async () => {
      await tick(4300);
    });
    assert.ok(f.calls.updatesGet - before >= 2);
  });

  it("an update_busy answer also shows Updating… (work-wolfpack-Wbo2sx0)", async () => {
    const m = await mountView(<PackPage />, { hash: "#/pack", api: fakeApi({ busy: true, available: "0.1.6" }).api });
    await clickUpdate(m.host);
    assert.match(chip(m.host)?.textContent ?? "", /Updating…/);
  });

  it("the machine's real installing state takes over from the local one (work-wolfpack-Wbo2sx0)", async () => {
    const opts: Parameters<typeof fakeApi>[0] = { available: "0.1.6" };
    const f = fakeApi(opts);
    const m = await mountView(<PackPage />, { hash: "#/pack", api: f.api });
    await clickUpdate(m.host);
    opts.state = "installing";
    await act(async () => {
      await tick(2600);
    });
    assert.match(chip(m.host)?.textContent ?? "", /Updating…/);
    opts.state = null;
    opts.available = null;
    opts.current = "0.1.6";
    await act(async () => {
      await tick(2600);
    });
    assert.equal(chip(m.host), null);
  });

  it("a new version for the unit clears the local Updating… (work-wolfpack-Wbo2sx0)", async () => {
    const opts: Parameters<typeof fakeApi>[0] = { available: "0.1.6" };
    const m = await mountView(<PackPage />, { hash: "#/pack", api: fakeApi(opts).api });
    await clickUpdate(m.host);
    assert.notEqual(chip(m.host), null);
    opts.current = "0.1.6";
    opts.available = null;
    await act(async () => {
      await tick(2600);
    });
    assert.equal(chip(m.host), null);
  });

  it("with no change after about 90 s the chip goes and a neutral line says no progress was reported (work-wolfpack-Wbo2sx0)", async () => {
    const m = await mountView(<PackPage />, { hash: "#/pack", api: fakeApi({ available: "0.1.6" }).api });
    const { markPendingUpdate } = await import("../pending-update.ts");
    mock.timers.enable({ apis: ["setTimeout"] });
    await act(async () => {
      markPendingUpdate("acme");
    });
    assert.notEqual(chip(m.host), null);
    await act(async () => {
      mock.timers.tick(91_000);
    });
    mock.timers.reset();
    assert.equal(chip(m.host), null);
    await openAcme(m.host);
    assert.match(text(m.host), /No update progress reported yet/);
    assert.equal(m.host.querySelector("[role='alert']"), null);
  });
});

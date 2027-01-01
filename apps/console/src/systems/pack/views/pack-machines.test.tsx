import { button, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { act } from "react";

const { PackPage } = await import("./index.tsx");
const { HealthSection } = await import("./machines.tsx");
const { MachinesSection } = await import("./sections.tsx");
const { clearAllPendingUpdates } = await import("../pending-update.ts");
const { answered, claimMachine, clearAllSent } = await import("../update-sent.ts");
afterEach(() => {
  clearAllPendingUpdates();
  clearAllSent();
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
    updateState?: Record<string, unknown>;
    /** Presence shaped like an older worker: no bundle components. */
    old?: boolean;
    /** The channel the hub lists for the machine (what presence reports). */
    channel?: string;
  } = {},
) {
  const calls = { updatesGet: 0, commands: [] as unknown[], healthGet: 0, machineUpdate: [] as unknown[], wolfRestart: [] as unknown[] };
  const api = {
    machines: {
      list: async () => ({ revision: 1, etag: "e", machines: [{ name: "acme", link: "online", channel: opts.channel ?? "stable", roles: ["worker", "hub"] }] }),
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
        machines: [
          {
            id: "acme",
            machine: "acme",
            link: "online",
            at: 1,
            ageS: 4,
            versions: { workerd: "0.1.5" },
            entries: [
              {
                machine: "acme",
                kind: "workerd",
                id: "acme",
                ...(opts.old ? {} : { components: { workerd: "0.1.5" } }),
                ...(opts.updateState ? { updateState: opts.updateState } : {}),
                ...(opts.state === "failed"
                  ? {
                      updateState: {
                        target: "pack",
                        host: "acme",
                        state: "failed",
                        current: "0.1.5",
                        latest: "0.1.6",
                        progress: null,
                        lastCheck: null,
                        channel: "stable",
                        auto: "off",
                        error: { code: "checksum", message: "Checksum mismatch", retryable: true },
                      },
                    }
                  : {}),
              },
            ],
          },
        ],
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

  it("a channel switch asks first, then sends only update.run {channel} (the machine stores the channel itself); Cancel sends nothing (work-wolfpack-AxyfcvY)", async () => {
    const f = fakeApi({ commands: ["update.run", "subscription.get", "subscription.set"] });
    const m = await mountView(<PackPage />, { hash: "#/pack", api: f.api });
    await openAcme(m.host);
    await act(async () => {
      await tick();
    });
    const select = m.host.querySelector("select[aria-label='Update channel for acme']") as HTMLSelectElement;
    assert.equal(select.value, "stable");
    const pick = async (v: string) =>
      act(async () => {
        Object.defineProperty(select, "value", { value: v, configurable: true });
        select.dispatchEvent(new window.Event("change", { bubbles: true }));
        await tick();
      });
    await pick("main");
    await pick("stable");
    assert.equal(button(m.host, /^switch to main and install it now$/i), undefined); // back to the original channel clears the confirm
    await pick("main");
    await act(async () => {
      button(m.host, /^cancel$/i)!.click();
      await tick();
    });
    assert.deepEqual(
      f.calls.commands.filter((c) => (c as { body: { kind: string } }).body.kind !== "subscription.get"),
      [],
    );
    await pick("main");
    await act(async () => {
      button(m.host, /^switch to main and install it now$/i)!.click();
      await tick();
      await tick();
    });
    const sent = f.calls.commands.filter((c) => (c as { body: { kind: string } }).body.kind !== "subscription.get");
    assert.deepEqual(sent, [{ path: { id: "acme" }, body: { kind: "update.run", args: { channel: "main" } } }]);
  });

  it("an older worker switches channel with subscription.set only, never update.run {channel}", async () => {
    const f = fakeApi({ old: true, commands: ["update.run", "subscription.get", "subscription.set"] });
    const m = await mountView(<PackPage />, { hash: "#/pack", api: f.api });
    await openAcme(m.host);
    await act(async () => {
      await tick();
    });
    const select = m.host.querySelector("select[aria-label='Update channel for acme']") as HTMLSelectElement;
    await act(async () => {
      Object.defineProperty(select, "value", { value: "main", configurable: true });
      select.dispatchEvent(new window.Event("change", { bubbles: true }));
      await tick();
    });
    await act(async () => {
      button(m.host, /^switch to main$/i)!.click();
      await tick();
    });
    const sent = f.calls.commands.filter((c) => (c as { body: { kind: string } }).body.kind !== "subscription.get");
    assert.deepEqual(sent, [{ path: { id: "acme" }, body: { kind: "subscription.set", args: { channel: "main", mode: "button" } } }]);
  });

  it("one machine-level Off / Ask / Auto saves {channel, mode} and never writes per-component overrides (work-wolfpack-AxyfcvY)", async () => {
    const f = fakeApi({ commands: ["update.run", "subscription.get", "subscription.set"] });
    const m = await mountView(<PackPage />, { hash: "#/pack", api: f.api });
    await openAcme(m.host);
    await act(async () => {
      await tick();
    });
    assert.equal(m.host.querySelectorAll("[role=radiogroup]").length, 1);
    await act(async () => {
      m.host.querySelector<HTMLElement>("[role=radiogroup] [data-mode=auto]")!.click();
      await tick();
    });
    const args = f.calls.commands
      .filter((c) => (c as { body: { kind: string } }).body.kind === "subscription.set")
      .map((c) => (c as { body: { args: unknown } }).body.args);
    assert.deepEqual(args, [{ channel: "stable", mode: "auto" }]);
  });

  it("the select shows the channel the machine answers (main), even with the dev demo flag set in the browser", async () => {
    const g = globalThis as { localStorage?: unknown };
    const prev = g.localStorage;
    g.localStorage = { getItem: (k: string) => (k === "wolfpack.dev.subscriptionDemo" ? "1" : null) }; // the removed dev fixture answered stable here
    try {
      const f = fakeApi({
        commands: ["update.run", "subscription.get", "subscription.set"],
        channel: "main",
        subscription: { data: { exists: true, channel: "main", mode: "button", components: {} } },
      });
      const m = await mountView(<PackPage />, { hash: "#/pack", api: f.api });
      await openAcme(m.host);
      await act(async () => {
        await tick();
      });
      assert.equal(m.host.querySelector<HTMLSelectElement>("select[aria-label='Update channel for acme']")!.value, "main");
    } finally {
      g.localStorage = prev;
    }
  });

  it("when the machine's file and its reported channel disagree, the select shows the reported one with a note", async () => {
    const f = fakeApi({ commands: ["update.run", "subscription.get", "subscription.set"], channel: "main" }); // subscription.get answers stable
    const m = await mountView(<PackPage />, { hash: "#/pack", api: f.api });
    await openAcme(m.host);
    await act(async () => {
      await tick();
    });
    assert.equal(m.host.querySelector<HTMLSelectElement>("select[aria-label='Update channel for acme']")!.value, "main");
    assert.match(text(m.host), /reports main, its update file says stable/);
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
    assert.ok(m.host.querySelector("select[aria-label='Update channel for acme']") === null);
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

  it("a failed update on a machine shows its code and offers Retry, which sends update.run with clearFailed", async () => {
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
    assert.deepEqual(f.calls.commands, [{ path: { id: "acme" }, body: { kind: "update.run", args: { clearFailed: true } } }]);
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

  it("a restart waiting for idle wolves says so and Restart now sends update.run force; Roll back sends update.rollback", async () => {
    const waiting = {
      target: "pack",
      host: "acme",
      state: "installing",
      phase: "waiting-idle",
      pendingIdle: true,
      current: "0.1.5",
      latest: "0.1.6",
      progress: null,
      lastCheck: null,
      channel: "stable",
      auto: "off",
    };
    const f = fakeApi({ commands: ["update.run", "update.rollback"], updateState: waiting });
    const m = await mountView(<PackPage />, { hash: "#/pack", api: f.api });
    assert.match(text(m.host), /Waiting for wolves to go idle\./);
    await act(async () => {
      button(m.host, /^restart now$/i)!.click();
      await tick();
    });
    await act(async () => {
      button(m.host, /^confirm restart now$/i)!.click();
      await tick();
    });
    assert.deepEqual(f.calls.commands, [{ path: { id: "acme" }, body: { kind: "update.run", args: { force: true } } }]);
    const g = fakeApi({
      commands: ["update.run", "update.rollback"],
      updateState: { ...waiting, state: "idle", phase: undefined, pendingIdle: undefined, previous: "0.1.4" },
    });
    unmountView();
    const n = await mountView(<PackPage />, { hash: "#/pack", api: g.api });
    await act(async () => {
      button(n.host, /^roll back to v0\.1\.4$/i)!.click();
      await tick();
    });
    await act(async () => {
      button(n.host, /^confirm roll back to v0\.1\.4$/i)!.click();
      await tick();
    });
    assert.deepEqual(g.calls.commands, [{ path: { id: "acme" }, body: { kind: "update.rollback", args: {} } }]);
  });

  it("keeps a sent update running past its time limit once the card has seen it wait for wolves", async () => {
    mock.timers.enable({ apis: ["Date"], now: new Date(2027, 0, 1, 14, 0).getTime() });
    const rows = [{ machine: "acme", name: "workerd", available: "0.1.6", state: "installing" }];
    answered("acme", claimMachine("acme", rows)!);
    const f = fakeApi({
      updateState: {
        target: "pack",
        host: "acme",
        state: "installing",
        phase: "waiting-idle",
        pendingIdle: true,
        current: "0.1.5",
        latest: "0.1.6",
        progress: null,
        lastCheck: null,
        channel: "stable",
        auto: "off",
      },
    });
    await mountView(<MachinesSection />, { hash: "#/pack", api: f.api });
    mock.timers.setTime(new Date(2027, 0, 1, 14, 20).getTime());
    assert.equal(claimMachine("acme", rows), null);
  });

  it("an update that stopped waiting says what was busy and that it retries, with no spinner", async () => {
    const updateState = {
      target: "pack",
      host: "acme",
      state: "available",
      blocked: "retries",
      waitingOn: [{ wolf: "wolfa", what: "build-check", subagent: true }],
      current: "0.1.5",
      latest: "0.1.6",
      progress: null,
      lastCheck: null,
      channel: "stable",
      auto: "off",
    };
    const m = await mountView(<PackPage />, { hash: "#/pack", api: fakeApi({ commands: ["update.run"], updateState }).api });
    await openAcme(m.host);
    const area = m.host.querySelector("[data-testid='machine-update-acme']")!;
    assert.match(
      area.textContent ?? "",
      /still available\..*because the wolves stayed busy\..*Still busy:.*wolfa: build-check \(sub-agent\).*It retries by itself within 30 minutes\./,
    );
    assert.ok(area.querySelector("[data-spinner]") === null);
  });

  for (const [name, updateState, lines] of [
    [
      "the waiting card",
      { state: "installing", phase: "waiting-idle", pendingIdle: true, waitingOn: [{ wolf: "wolfa", what: "build-ch…" }] },
      ["A wolf is finishing what it is doing:", "wolfa: build-ch…", "The update then starts by itself.", "Restart now interrupts whatever is still running."],
    ],
    [
      "the blocked card",
      { state: "available", blocked: "stays", waitingOn: [{ wolf: "wolfa" }, { wolf: "wolfb", what: "build-ch…" }], waitingMore: 2 },
      [
        "The update is still available. It was not installed because the wolves stayed busy.",
        "Still busy:",
        "wolfa",
        "wolfb: build-ch…",
        "and 2 more things not listed",
        "Press Update when they finish.",
        "Restart now interrupts whatever is still running.",
      ],
    ],
  ] as const) {
    it(`what an update waits for: ${name}`, async () => {
      const full = { target: "pack", host: "acme", current: "0.1.5", latest: "0.1.6", progress: null, lastCheck: null, channel: "stable", auto: "off" };
      const m = await mountView(<PackPage />, { hash: "#/pack", api: fakeApi({ commands: ["update.run"], updateState: { ...full, ...updateState } }).api });
      await openAcme(m.host);
      const status = m.host.querySelector("[data-testid='machine-update-acme'] [role='status']")!;
      assert.deepEqual(
        [...status.querySelectorAll("p, li")].map((p) => p.textContent),
        [...lines],
      );
    });
  }

  it("switching a machine from main to stable warns about the downgrade before it sends update.run {channel}", async () => {
    const f = fakeApi({
      commands: ["update.run", "subscription.get", "subscription.set"],
      channel: "main",
      subscription: { data: { exists: true, channel: "main", mode: "button", components: {} } },
    });
    const m = await mountView(<PackPage />, { hash: "#/pack", api: f.api });
    await openAcme(m.host);
    await act(async () => {
      await tick();
    });
    const sel = m.host.querySelector<HTMLSelectElement>("select[aria-label='Update channel for acme']")!;
    await act(async () => {
      Object.defineProperty(sel, "value", { value: "stable", configurable: true });
      sel.dispatchEvent(new window.Event("change", { bubbles: true }));
      await tick();
    });
    assert.match(text(m.host), /usually a downgrade/);
    assert.equal(
      f.calls.commands.some((c) => (c as { body: { kind: string } }).body.kind === "update.run"),
      false,
    );
    await act(async () => {
      button(m.host, /^switch to stable and install it now$/i)!.click();
      await tick();
    });
    const run = f.calls.commands.find((c) => (c as { body: { kind: string } }).body.kind === "update.run") as { body: { args: { channel: string } } };
    assert.equal(run.body.args.channel, "stable");
    assert.equal(
      f.calls.commands.some((c) => (c as { body: { kind: string } }).body.kind === "subscription.set"),
      false,
    );
  });

  it("an older worker (update.run, no bundle) that is behind gets one Update that sends update.run {} and says it updates each part separately", async () => {
    const f = fakeApi({ old: true, available: "0.1.6" });
    const m = await mountView(<PackPage />, { hash: "#/pack", api: f.api });
    assert.match(text(m.host), /older updater: updates each part separately/);
    await act(async () => {
      button(m.host, /^update$/i)!.click();
      await tick();
    });
    await act(async () => {
      button(m.host, /^confirm update$/i)!.click();
      await tick();
    });
    assert.deepEqual(f.calls.commands, [{ path: { id: "acme" }, body: { kind: "update.run", args: {} } }]);
  });

  it("an older worker with nothing behind says Up to date, and one that failed offers Retry", async () => {
    const m = await mountView(<PackPage />, { hash: "#/pack", api: fakeApi({ old: true }).api });
    assert.match(text(m.host), /Up to date/);
    unmountView();
    const n = await mountView(<PackPage />, { hash: "#/pack", api: fakeApi({ old: true, state: "failed", available: "0.1.6" }).api });
    assert.notEqual(button(n.host, /^retry$/i), undefined);
  });

  it("an already-running answer to Update now is not a red error: the row keeps reading Updating… (work-wolfpack-Wbo2sx0)", async () => {
    const f = fakeApi({ busy: true, available: "0.1.6" });
    const m = await mountView(<PackPage />, { hash: "#/pack", api: f.api });
    await openAcme(m.host);
    await act(async () => {
      button(m.host, /^update$/i)!.click();
      await tick();
    });
    await act(async () => {
      button(m.host, /^confirm update/i)!.click();
      await tick();
    });
    assert.ok(m.host.querySelector("[role='alert']") === null);
    assert.equal(f.calls.commands.length > 0, true);
    assert.doesNotMatch(text(m.host), /already running on that machine/);
  });

  /** Opens the card, clicks Update for workerd and confirms. */
  async function clickUpdate(host: HTMLElement): Promise<void> {
    await openAcme(host);
    await act(async () => {
      button(host, /^update$/i)!.click();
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
    assert.equal(button(m.host, /^update$/i)?.disabled ?? true, true);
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
    assert.ok(m.host.querySelector("[role='alert']") === null);
  });
});

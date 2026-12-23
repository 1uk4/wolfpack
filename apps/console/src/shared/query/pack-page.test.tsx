import { button, location, createConnectionStore, mountView, text, tick, unmountView } from "../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";
import { V1ClientError } from "@wolfpack/client";

const { memoryKeyValue } = await import("./persist.ts");
/** Mounts the page on a working hub with the given storage, then re-reads once so the persisted copy is written (saving starts after the restore). */
async function seedStorage(hash: string, storage: ReturnType<typeof memoryKeyValue>): Promise<void> {
  const first = await mountView(<PackPage />, { hash, api: fakeApi().api, storage });
  await act(async () => {
    await first.queryClient.invalidateQueries();
    await tick();
  });
  unmountView();
}

// The test window has no history: a stand-in that records replaces (the update arrival must replace, not push).
const replaces: string[] = [];
Object.assign(window, {
  history: {
    length: 1,
    replaceState: (_s: unknown, _t: string, url: string) => {
      replaces.push(url);
      location.hash = url;
    },
  },
});
const { PackPage, WorkspaceTab } = await import("../../systems/pack/views/index.tsx");

afterEach(unmountView);

const health = {
  status: "degraded",
  at: 1,
  hub: { status: "ok", version: "0.2.0" },
  machines: [{ id: "acme", machine: "acme", status: "degraded", reason: "slow", ageS: 4 }],
  wolves: [{ name: "alpha", machine: "acme", status: "ok" }],
};

/** A fake `/v1` client that counts calls. `rows` is what `machines.list` answers; a test changes it to simulate the pack changing. */
function fakeApi() {
  const calls = { machinesList: 0, wolvesList: 0, tokens: 0, retire: [] as unknown[][], command: [] as unknown[], ws: [] as unknown[] };
  const state = { behind: true, machines: [{ name: "acme", link: "online", channel: "stable", roles: ["worker"] }] };
  const api = {
    machines: {
      list: async () => {
        calls.machinesList++;
        return { revision: 3, etag: "e.3", machines: state.machines };
      },
      keys: async (a: { path: { id: string } }) => ({
        keys:
          a.path.id === "acme"
            ? [
                { name: "anthropic", set: true },
                { name: "openai", set: false },
              ]
            : [{ name: "deepgram", set: true }],
      }),
      command: async (a: unknown) => {
        calls.command.push(a);
        return { id: "c1", ok: true };
      },
    },
    wolves: {
      list: async () => {
        calls.wolvesList++;
        return {
          items: [
            { id: "alpha", name: "alpha", machine: "acme", state: "online", status: "online" },
            { id: "old", name: "old", machine: "acme", state: "offline", status: "retired" },
          ],
          next: null,
        };
      },
      restart: async () => ({}),
      retire: async (...a: unknown[]) => {
        calls.retire.push(a);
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
    pack: { health: async () => health },
    workspaces: {
      list: async () => ({ items: [{ id: "wolfpack", name: "wolfpack", label: "Wolfpack", revision: 1 }], next: null }),
      create: async (a: unknown) => {
        calls.ws.push(a);
        return {};
      },
      delete: async () => {
        throw new V1ClientError("conflict", "wolf alpha still subscribes to wolfpack", undefined, undefined, 409);
      },
    },
    updates: {
      get: async () => ({
        channel: "stable",
        checkedAt: "x",
        outdated: state.behind,
        components: [
          {
            name: "workerd",
            machine: "acme",
            channel: "stable",
            current: "0.1.5",
            available: state.behind ? "0.1.6" : null,
            notesUrl: null,
            state: null,
            online: true,
            commands: ["update.run"],
          },
        ],
      }),
    },
    identity: {
      listTokens: async () => {
        calls.tokens++;
        return {
          items: [
            { id: "t1", label: "Phone", kind: "browser", self: true, lastUsedAt: null },
            { id: "t2", label: "Old laptop", kind: "browser", self: false, lastUsedAt: null },
          ],
          next: null,
        };
      },
      revokeToken: async () => {
        throw new V1ClientError("forbidden", "owner only", undefined, undefined, 403);
      },
      mintPairingCode: async () => ({ code: "ab12", expiresAt: "2026-12-03T10:00:00Z" }),
    },
  };
  return { api, calls, state };
}

describe("Pack page on a fake SDK client", () => {
  it("lists machines with their link and the workerd version from presence", async () => {
    const m = await mountView(<PackPage />, { hash: "#/pack", api: fakeApi().api });
    assert.match(text(m.host), /acme/);
    assert.match(text(m.host), /online/i);
    assert.match(text(m.host), /v0\.1\.5/);
  });

  it("restart sends the hub's command body (kind), and says so in plain words when the machine did not get it", async () => {
    const f = fakeApi();
    f.api.pack.health = async () => ({ ...health, machines: [{ id: "acme", machine: "acme", status: "down", reason: "offline", ageS: 4 }] });
    const m = await mountView(<PackPage />, { hash: "#/pack", api: f.api });
    await act(async () => {
      m.host.querySelector<HTMLButtonElement>("button[aria-label='Open acme']")!.click();
      await tick();
    });
    await act(async () => {
      button(m.host, /^restart workerd$/i)!.click();
      await tick();
    });
    await act(async () => {
      button(m.host, /^confirm restart workerd$/i)!.click();
      await tick();
    });
    assert.deepEqual(f.calls.command, [{ path: { id: "acme" }, body: { kind: "workerd.restart" } }]);
    assert.match(text(m.host), /Restart sent to acme/);
    f.api.machines.command = async () => ({ id: "c2", ok: false, code: "not_sent_offline", message: "acme is offline" });
    await act(async () => {
      button(m.host, /^restart workerd$/i)!.click();
      await tick();
    });
    await act(async () => {
      button(m.host, /^confirm restart workerd$/i)!.click();
      await tick();
    });
    assert.match(text(m.host), /That machine is offline, so it did not get the command\./);
    assert.doesNotMatch(text(m.host), /Restart sent to acme\.\s*$/);
  });

  it("lists wolves without the retired ones", async () => {
    const m = await mountView(<PackPage />, { hash: "#/pack?section=wolves", api: fakeApi().api });
    assert.match(text(m.host), /alpha/);
    assert.doesNotMatch(text(m.host), /old/);
  });

  it("shows the graded health with the reason a machine is degraded", async () => {
    const m = await mountView(<PackPage />, { hash: "#/pack?section=health", api: fakeApi().api });
    assert.match(text(m.host), /degraded/);
    assert.match(text(m.host), /machine · slow/);
  });

  it("keys: lists providers by machine as a grid without key values", async () => {
    const k = await mountView(<PackPage />, { hash: "#/pack?section=keys", api: fakeApi().api });
    assert.equal(k.host.querySelector("select"), null);
    assert.match(text(k.host), /Anthropic/);
    assert.match(text(k.host), /can.t take keys \(update its workerd\)/);
  });

  it("devices: mints a pairing code, shows the #/pair?code= link, and does not fetch the pack", async () => {
    const f = fakeApi();
    const d = await mountView(<PackPage embedded section="devices" />, { hash: "#/pack?section=devices", api: f.api });
    await act(async () => {
      button(d.host, /pair a new device/i)!.click();
      await tick();
    });
    assert.match(text(d.host), /https:\/\/hub\.example\/#\/pair\?code=ab12/);
    assert.equal(f.calls.machinesList + f.calls.wolvesList, 0);
    assert.equal(d.host.querySelector("[data-testid=device-qr]")?.getAttribute("aria-label"), "Pairing QR code");
  });

  it("shows the hub's refusal when a non-owner revokes a device (a real V1ClientError, code forbidden)", async () => {
    const d = await mountView(<PackPage />, { hash: "#/pack?section=devices", api: fakeApi().api });
    await act(async () => {
      button(d.host, /^revoke$/i)!.click();
      await tick();
    });
    await act(async () => {
      button(d.host, /confirm revoke/i)!.click();
      await tick();
    });
    assert.match(text(d.host), /Old laptop/, "a refused revoke leaves the device in the list");
  });

  it("retire sends the pack etag as If-Match", async () => {
    const f = fakeApi();
    const w = await mountView(<PackPage />, { hash: "#/pack?section=wolves", api: f.api });
    await act(async () => {
      button(w.host, /^retire$/i)!.click();
      await tick();
    });
    await act(async () => {
      button(w.host, /confirm retire/i)!.click();
      await tick();
    });
    assert.deepEqual(f.calls.retire, [[{ path: { name: "alpha" } }, { ifMatch: "e.3" }]]);
  });

  it("serves a stored copy with its as-of time when the hub does not answer", async () => {
    const storage = memoryKeyValue();
    await seedStorage("#/pack?section=wolves", storage);
    const f = fakeApi();
    f.api.wolves.list = async () => {
      throw new TypeError("Failed to fetch");
    };
    const w = await mountView(<PackPage />, { hash: "#/pack?section=wolves", api: f.api, storage });
    assert.match(text(w.host), /As of/);
    assert.match(text(w.host), /alpha/);
  });

  it("does not show a stored copy for a refusal: a 403 is an error", async () => {
    const storage = memoryKeyValue();
    await seedStorage("#/pack", storage);
    const f = fakeApi();
    f.api.machines.list = async () => {
      throw new V1ClientError("forbidden", "not allowed here", undefined, undefined, 403);
    };
    const m = await mountView(<PackPage />, { hash: "#/pack", api: f.api, storage });
    assert.match(text(m.host), /Only the owner can see machines/);
    assert.doesNotMatch(text(m.host), /As of/);
  });

  it("disables writes on Machines and on Devices while the hub is down", async () => {
    const connection = createConnectionStore();
    connection.report("fail");
    const down = fakeApi();
    down.api.pack.health = async () => ({ ...health, machines: [{ id: "acme", machine: "acme", status: "down", reason: "offline", ageS: 4 }] });
    const m = await mountView(<PackPage />, { hash: "#/pack", api: down.api, connection });
    await act(async () => {
      m.host.querySelector<HTMLButtonElement>("button[aria-label='Open acme']")!.click();
      await tick();
    });
    assert.equal(button(m.host, /restart workerd/i)!.disabled, true);
    unmountView();
    const d = await mountView(<PackPage />, { hash: "#/pack?section=devices", api: fakeApi().api, connection });
    assert.equal(button(d.host, /pair a new device/i)!.disabled, true);
    assert.equal(button(d.host, /^revoke$/i)!.disabled, true);
  });

  it("an error shows Retry, and Retry asks the hub again", async () => {
    const f = fakeApi();
    let n = 0;
    f.api.machines.list = async () => {
      n++;
      throw new Error("hub down");
    };
    const m = await mountView(<PackPage />, { hash: "#/pack", api: f.api });
    assert.match(text(m.host), /Couldn't load machines/);
    assert.equal(n, 1);
    await act(async () => {
      button(m.host, /retry/i)!.click();
      await tick();
    });
    assert.equal(n, 2);
  });

  it("a pack.machines event refetches and shows the new rows; a resync refetches too", async () => {
    const f = fakeApi();
    const m = await mountView(<PackPage />, { hash: "#/pack", api: f.api });
    assert.equal(f.calls.machinesList, 1);
    f.state.machines = [{ name: "acme", link: "offline", channel: "stable", roles: ["worker"] }];
    await act(async () => {
      m.hub.emit("pack.machines", "machine.link-changed");
      await tick(350);
    });
    assert.equal(f.calls.machinesList, 2);
    assert.match(text(m.host), /offline/i);
    await act(async () => {
      m.hub.resync();
      await tick();
    });
    assert.equal(f.calls.machinesList, 3);
  });
});

describe("Pack Domains are the hub's workspaces (work-wolfpack-6HekjhV)", () => {
  it("lists them, adds one through workspaces.create, and shows the hub's conflict message on delete", async () => {
    const f = fakeApi();
    const m = await mountView(<WorkspaceTab />, { hash: "#/settings?tab=workspace", api: f.api });
    await act(async () => {
      await tick();
      await tick();
    });
    assert.match(text(m.host), /Wolfpack/);
    const input = m.host.querySelector('input[aria-label="Domain name"]') as HTMLInputElement;
    input.value = "fresh";
    await act(async () => {
      m.host.querySelector("form")!.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event("submit", { bubbles: true, cancelable: true }));
      await tick();
    });
    assert.deepEqual(f.calls.ws, [{ body: { name: "fresh" } }]);
    await act(async () => {
      button(m.host, /^delete wolfpack$/i)!.click();
      await tick();
    });
    await act(async () => {
      button(m.host, /^confirm delete wolfpack$/i)!.click();
      await tick();
    });
    assert.match(text(m.host), /still subscribes/);
  });
});

describe("Pack arrival from the update notice (work-wolfpack-6HekjhV)", () => {
  it("starts update.run once per named component on an online machine, and clears the parameter", async () => {
    const f = fakeApi();
    await mountView(<PackPage />, { hash: "#/pack?section=machines&update=acme:console,hubd", api: f.api });
    await act(async () => {
      await tick();
      await tick();
    });
    assert.deepEqual(f.calls.command, [
      { path: { id: "acme" }, body: { kind: "update.run", args: { component: "console" } } },
      { path: { id: "acme" }, body: { kind: "update.run", args: { component: "hubd" } } },
    ]);
    assert.doesNotMatch(location.hash, /update=/);
  });
  it("starts nothing on a machine with nothing behind, and replaces the history entry", async () => {
    const f = fakeApi();
    f.state.behind = false;
    replaces.length = 0;
    await mountView(<PackPage />, { hash: "#/pack?section=machines&update=acme:workerd", api: f.api });
    await act(async () => {
      await tick();
      await tick();
    });
    assert.deepEqual(f.calls.command, []);
    assert.deepEqual(replaces, ["#/pack?section=machines&machine=acme"]);
    assert.doesNotMatch(location.hash, /update=/);
  });
  it("does nothing for a machine that is not in the pack", async () => {
    const f = fakeApi();
    await mountView(<PackPage />, { hash: "#/pack?section=machines&update=ghost:console", api: f.api });
    await act(async () => {
      await tick();
      await tick();
    });
    assert.deepEqual(f.calls.command, []);
  });
});

describe("Pack sub-tabs under Settings", () => {
  const tabNames = (host: Element) =>
    [...host.querySelectorAll('[aria-label="Pack sections"] a, [aria-label="Pack sections"] [role="tab"]')].map((t) => t.textContent);
  it("leaves out Domains and Updates when embedded, and keeps them standalone", async () => {
    const f = fakeApi();
    const embedded = await mountView(<PackPage embedded />, { hash: "#/settings?tab=pack", api: f.api });
    assert.deepEqual(tabNames(embedded.host), ["Machines", "Wolves", "Keys & devices", "This device", "Health"]);
    unmountView();
    const alone = await mountView(<PackPage />, { hash: "#/pack", api: f.api });
    assert.deepEqual(tabNames(alone.host), ["Machines", "Wolves", "Keys & devices", "Domains", "This device", "Health", "Updates"]);
  });

  it("sends an embedded ?section=domains or updates to its own Settings tab", async () => {
    const f = fakeApi();
    await mountView(<PackPage embedded />, { hash: "#/settings?tab=pack&section=domains", api: f.api });
    assert.equal(location.hash, "#/settings?tab=workspace");
    unmountView();
    await mountView(<PackPage embedded />, { hash: "#/settings?tab=pack&section=updates", api: f.api });
    assert.equal(location.hash, "#/settings?tab=updates");
  });
});

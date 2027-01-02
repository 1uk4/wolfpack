import { button, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";

const storage = { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} };
Object.assign(window, { localStorage: storage, sessionStorage: storage });
const { SidebarFooter } = await import("./sidebar-footer.tsx");
const { clearAllSent } = await import("../update-sent.ts");

afterEach(() => {
  unmountView();
  clearAllSent();
});

const presence = (updateState?: object) => ({
  machines: [
    {
      id: "mac",
      machine: "mac",
      link: "online",
      at: 1,
      ageS: 0,
      versions: {},
      entries: [{ machine: "mac", kind: "workerd", id: "mac", ...(updateState ? { updateState } : {}) }],
    },
  ],
  wolves: [],
  consoles: [],
  hub: { machine: "hub", entry: { machine: "hub", kind: "hubd", id: "hubd" } },
});
const row = (state: string | null) => ({
  name: "workerd",
  machine: "mac",
  channel: "stable",
  current: "0.1.0",
  available: "0.2.0",
  notesUrl: null,
  state,
  online: true,
  commands: ["update.run"],
});
const api = (get: () => Promise<unknown>, state: string | null = null, sent: unknown[] = []) => ({
  presence: { get },
  updates: { get: async () => ({ channel: "stable", checkedAt: null, outdated: true, components: [row(state)] }) },
  machines: {
    command: async (a: unknown) => {
      sent.push(a);
      return { ok: true, result: { ok: true } };
    },
  },
});
const mount = async (a: unknown) => {
  const { host } = await mountView(<SidebarFooter online={4} total={5} />, { hash: "#/", api: a });
  await tick();
  return host;
};

describe("sidebar footer", () => {
  it("counts the wolves online and says what a waiting update waits for, linking to Updates", async () => {
    const waiting = { state: "installing", phase: "waiting-idle", waitingOn: [{ wolf: "scout" }] };
    const host = await mount(api(async () => presence(waiting), "installing"));
    assert.match(text(host), /4 of 5 online/);
    const link = host.querySelector('a[href="#/settings?page=pack&sub=updates"]')!;
    assert.equal(link.textContent, "mac: update waiting for scout");
  });

  it("names each busy wolf once and counts what is not listed, waiting or blocked", async () => {
    const waitingOn = [
      { wolf: "alpha", kind: "command" },
      { wolf: "alpha", kind: "model" },
      { wolf: "beta", kind: "loop" },
    ];
    const line = async (updateState: object) => {
      const host = await mount(api(async () => presence(updateState), "installing"));
      const said = host.querySelector('a[href="#/settings?page=pack&sub=updates"]')?.textContent;
      unmountView();
      return said;
    };
    assert.equal(await line({ state: "installing", phase: "waiting-idle", waitingOn, waitingMore: 2 }), "mac: update waiting for alpha, beta and 2 more");
    assert.equal(await line({ state: "idle", blocked: "retries", waitingOn }), "mac: not updated yet, still busy: alpha, beta");
    assert.equal(await line({ state: "installing", phase: "waiting-idle" }), "mac: update waiting for wolves to go idle");
    assert.equal(await line({ state: "idle", blocked: "retries" }), "mac: not updated yet");
  });

  it("names the machine whose update failed and retries it once", async () => {
    const sent: unknown[] = [];
    const host = await mount(api(async () => presence(), "failed", sent));
    assert.match(text(host), /mac: update failed/);
    assert.ok(host.querySelector('button[aria-label="Retry update on mac"]'), "the row Retry names its machine");
    await act(async () => {
      button(host, /^Retry$/)!.click();
      await tick();
    });
    assert.equal(sent.length, 1);
    assert.match(JSON.stringify(sent[0]), /"clearFailed":true/);
  });

  it("names the machine on a rejected retry", async () => {
    const a = api(async () => presence(), "failed");
    a.machines.command = async () => {
      throw new Error("nope");
    };
    const host = await mount(a);
    await act(async () => {
      button(host, /^Retry$/)!.click();
      await tick();
    });
    assert.match(text(host), /mac: Update failed: nope/);
  });

  it("shows a load error with Retry, and Retry loads the machines", async () => {
    let fail = true;
    const host = await mount(
      api(async () => {
        if (fail) throw new Error("down");
        return { ...presence(), machines: [] };
      }),
    );
    assert.match(text(host), /Could not load the pack/);
    fail = false;
    await act(async () => {
      button(host, /^Retry$/)!.click();
      await tick();
    });
    assert.match(text(host), /No machines reporting/);
  });
});

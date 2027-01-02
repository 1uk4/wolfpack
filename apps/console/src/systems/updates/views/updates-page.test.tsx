import { button, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { act } from "react";

const { UpdatesPage } = await import("./index.tsx");
const { UpdateBanner } = await import("../../../shared/app/update-banner.tsx");

const store = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } });
beforeEach(() => store.clear());
afterEach(unmountView);

const view = (over: Partial<{ available: string | null; online: boolean; commands: string[]; state: string | null }> = {}) => ({
  channel: "stable",
  checkedAt: "2026-12-03T10:00:00Z",
  outdated: true,
  components: [
    { name: "hubd", machine: null, channel: "stable", current: "0.2.0", available: null, notesUrl: null, state: null, online: true, commands: [] },
    {
      name: "workerd",
      machine: "acme",
      channel: "stable",
      current: "0.1.5",
      available: over.available === undefined ? "0.1.6" : over.available,
      notesUrl: null,
      state: over.state ?? null,
      online: over.online ?? true,
      commands: over.commands ?? ["update.run", "workerd.restart"],
    },
  ],
});

function fakeApi(v = view()) {
  const calls = { command: [] as unknown[], notes: [] as unknown[] };
  const state = {
    v,
    notes: { component: "workerd", version: "0.1.6", status: "ok", body: "Fixed the thing", url: "https://github.com/x/releases/tag/workerd/v0.1.6" } as Record<
      string,
      unknown
    >,
  };
  const api = {
    updates: {
      get: async () => state.v,
      notes: async (a: unknown) => {
        calls.notes.push(a);
        return state.notes;
      },
    },
    machines: {
      command: async (a: unknown) => {
        calls.command.push(a);
        return { id: "c1", ok: true };
      },
    },
  };
  return { api, calls, state };
}

describe("update banner", () => {
  it("shows nothing when nothing is behind, a quiet line when something is, and stays hidden once dismissed for those versions", async () => {
    const none = await mountView(<UpdateBanner />, { hash: "#/", api: fakeApi(view({ available: null })).api });
    assert.equal(text(none.host), "");
    unmountView();

    const f = fakeApi();
    const m = await mountView(<UpdateBanner />, { hash: "#/", api: f.api });
    assert.match(text(m.host), /An update is available/);
    assert.equal(m.host.querySelector("a")?.getAttribute("href"), "#/pack/updates");
    await act(async () => {
      button(m.host, /^$/)?.click();
      await tick();
    });
    assert.equal(text(m.host), "");
    unmountView();

    const again = await mountView(<UpdateBanner />, { hash: "#/", api: f.api });
    assert.equal(text(again.host), "", "dismissed for this version");
    unmountView();

    f.state.v = view({ available: "0.1.7" });
    const newer = await mountView(<UpdateBanner />, { hash: "#/", api: f.api });
    assert.match(text(newer.host), /An update is available/, "a newer release shows it again");
  });

  it("counts in the height that fixed buttons stay below, until it is dismissed", async () => {
    const proto = HTMLElement.prototype as unknown as { getBoundingClientRect: () => { height: number } };
    const real = proto.getBoundingClientRect;
    proto.getBoundingClientRect = () => ({ height: 45 });
    try {
      const m = await mountView(<UpdateBanner />, { hash: "#/", api: fakeApi().api });
      assert.equal(document.documentElement.style.getPropertyValue("--banner-h"), "45px");
      await act(async () => {
        m.host.querySelector("button")?.click();
        await tick();
      });
      assert.equal(document.documentElement.style.getPropertyValue("--banner-h"), "0px");
    } finally {
      proto.getBoundingClientRect = real;
    }
  });

  it("shows nothing when the hub does not answer", async () => {
    const f = fakeApi();
    f.api.updates.get = async () => {
      throw new Error("hub down");
    };
    const m = await mountView(<UpdateBanner />, { hash: "#/", api: f.api });
    assert.equal(text(m.host), "");
  });
});

describe("Updates page on a fake SDK client", () => {
  it("lists each component with its version and what is newer", async () => {
    const m = await mountView(<UpdatesPage />, { hash: "#/pack/updates", api: fakeApi().api });
    assert.match(text(m.host), /workerd on acme/);
    assert.match(text(m.host), /v0\.1\.6 available/);
    assert.match(text(m.host), /up to date/);
  });

  it("Update now sends update.run for the component to that machine", async () => {
    const f = fakeApi();
    const m = await mountView(<UpdatesPage />, { hash: "#/pack/updates", api: f.api });
    await act(async () => {
      button(m.host, /^update now$/i)!.click();
      await tick();
    });
    assert.deepEqual(f.calls.command, [{ path: { id: "acme" }, body: { kind: "update.run", args: { component: "workerd" } } }]);
    assert.match(text(m.host), /Update started on acme/);
  });

  it("Update now is off when the machine is offline or did not advertise update.run", async () => {
    const off = await mountView(<UpdatesPage />, { hash: "#/pack/updates", api: fakeApi(view({ online: false })).api });
    assert.equal(button(off.host, /^update now$/i)!.disabled, true);
    unmountView();
    const old = await mountView(<UpdatesPage />, { hash: "#/pack/updates", api: fakeApi(view({ commands: [] })).api });
    assert.equal(button(old.host, /^update now$/i)!.disabled, true);
  });

  it("shows the release notes on demand, and the plain link when the hub says they are unavailable", async () => {
    const f = fakeApi();
    const m = await mountView(<UpdatesPage />, { hash: "#/pack/updates", api: f.api });
    assert.equal(f.calls.notes.length, 0, "not fetched until asked");
    await act(async () => {
      button(m.host, /release notes/i)!.click();
      await tick();
    });
    assert.match(text(m.host), /Fixed the thing/);
    assert.deepEqual(f.calls.notes, [{ query: { component: "workerd", version: "0.1.6" } }]);
    unmountView();

    const g = fakeApi();
    g.state.notes = { component: "workerd", version: "0.1.6", status: "unavailable", url: "https://github.com/x/releases/tag/workerd/v0.1.6" };
    const u = await mountView(<UpdatesPage />, { hash: "#/pack/updates", api: g.api });
    await act(async () => {
      button(u.host, /release notes/i)!.click();
      await tick();
    });
    assert.match(text(u.host), /could not be loaded/);
    assert.match(u.host.innerHTML, /releases\/tag\/workerd\/v0\.1\.6/);
  });

  it("says a version has no release notes, with no link", async () => {
    const f = fakeApi();
    f.state.notes = { component: "workerd", version: "0.1.6", status: "none" };
    const m = await mountView(<UpdatesPage />, { hash: "#/pack/updates", api: f.api });
    await act(async () => {
      button(m.host, /release notes/i)!.click();
      await tick();
    });
    assert.match(text(m.host), /There are no release notes for this version\./);
    assert.doesNotMatch(m.host.innerHTML, /github/);
  });

  it("asks for a wolf's notes as wolfd, and asks nothing for a part that has no releases", async () => {
    const v = view();
    v.components[1]!.name = "wolfd/acme-wolf";
    const f = fakeApi(v);
    const m = await mountView(<UpdatesPage />, { hash: "#/pack/updates", api: f.api });
    await act(async () => {
      button(m.host, /release notes/i)!.click();
      await tick();
    });
    assert.deepEqual(f.calls.notes, [{ query: { component: "wolfd", version: "0.1.6" } }]);
    unmountView();

    v.components[1]!.name = "cli";
    const g = fakeApi(v);
    const c = await mountView(<UpdatesPage />, { hash: "#/pack/updates", api: g.api });
    await act(async () => {
      button(c.host, /release notes/i)!.click();
      await tick();
    });
    assert.match(text(c.host), /There are no release notes for this version\./);
    assert.equal(g.calls.notes.length, 0);
  });

  it("Update now shows a timeout and a machine-side failure in plain words, not as started", async () => {
    const f = fakeApi();
    f.api.machines.command = async () => ({ id: "c1", ok: false, code: "timeout" });
    const m = await mountView(<UpdatesPage />, { hash: "#/pack/updates", api: f.api });
    await act(async () => {
      button(m.host, /^update now$/i)!.click();
      await tick();
    });
    assert.match(text(m.host), /The machine did not answer in time\. It may still be working; check again in a minute\./);
    assert.doesNotMatch(text(m.host), /Update started/);
    f.api.machines.command = async () => ({ id: "c2", ok: false, code: "update_failed", message: "checksum mismatch" });
    await act(async () => {
      button(m.host, /^update now$/i)!.click();
      await tick();
    });
    assert.match(text(m.host), /checksum mismatch/);
  });

  it("shows the hub's refusal when a non-owner starts an update", async () => {
    const { V1ClientError } = await import("@wolfpack/client");
    const f = fakeApi();
    f.api.machines.command = async () => {
      throw new V1ClientError("forbidden", "owner only", undefined, undefined, 403);
    };
    const m = await mountView(<UpdatesPage />, { hash: "#/pack/updates", api: f.api });
    await act(async () => {
      button(m.host, /^update now$/i)!.click();
      await tick();
    });
    assert.doesNotMatch(text(m.host), /Update started/, "a refused update does not report a start");
  });
});

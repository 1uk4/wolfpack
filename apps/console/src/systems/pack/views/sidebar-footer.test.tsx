import { button, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";

const storage = { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} };
Object.assign(window, { localStorage: storage, sessionStorage: storage });
const { SidebarFooter } = await import("./sidebar-footer.tsx");
const { MachinesSection } = await import("./sections.tsx");
const { clearAllSent } = await import("../update-sent.ts");

afterEach(() => {
  unmountView();
  clearAllSent();
});

type Host = { id: string; updateState?: object; link?: string };
const presence = (hosts: Host[]) => ({
  machines: hosts.map(({ id, updateState, link = "online" }) => ({
    id,
    machine: id,
    link,
    at: 1,
    ageS: 0,
    versions: {},
    entries: [{ machine: id, kind: "workerd", id, ...(updateState ? { updateState } : {}) }],
  })),
  wolves: [],
  consoles: [],
  hub: { machine: "hub", entry: { machine: "hub", kind: "hubd", id: "hubd" } },
});
const row = (o: { name?: string; machine?: string | null; state?: string | null; available?: string | null; online?: boolean } = {}) => ({
  name: "workerd",
  machine: "mac",
  channel: "stable",
  current: "0.1.0",
  available: "0.2.0",
  notesUrl: null,
  state: null,
  online: true,
  commands: ["update.run"],
  ...o,
});
function api(rows: object[], hosts: Host[] = [{ id: "mac" }]) {
  const sent: unknown[] = [];
  return {
    sent,
    presence: { get: async () => presence(hosts) },
    updates: { get: async () => ({ channel: "stable", checkedAt: null, outdated: true, components: [...rows] }) },
    machines: {
      list: async () => ({
        etag: "e",
        machines: hosts.map(({ id, link = "online" }) => ({ name: id, link, roles: ["hub"], versions: {}, bundle: true, busyWolves: 0 })),
      }),
      command: async (a: unknown) => {
        sent.push(a);
        return { ok: true, result: { ok: true } };
      },
    },
  };
}
const mount = async (a: unknown, extra = false) => {
  const view = await mountView(
    <>
      <SidebarFooter online={4} total={5} />
      {extra ? <MachinesSection /> : null}
    </>,
    { hash: "#/", api: a },
  );
  await act(async () => {
    await tick();
    await tick();
  });
  return view;
};
const footer = (host: Element) => host.querySelector("[data-testid=sidebar-footer]")!;
const link = (host: Element) => footer(host).querySelector('a[href="#/settings?page=pack"]');
const press = async (el: Element, name: RegExp) => {
  await act(async () => {
    button(el, name)!.click();
    await tick();
  });
};
/** The card's buttons ask for a second click. */
const confirmOnCard = async (host: Element, name: "Update" | "Retry") => {
  const card = host.querySelector("[data-testid=machine-update-mac]")!;
  await press(card, new RegExp(`^${name}$`));
  await press(card, new RegExp(`^(Confirm.*|${name})$`, "i"));
};
const reload = async (view: Awaited<ReturnType<typeof mount>>) => {
  await act(async () => {
    await view.queryClient.invalidateQueries();
    await tick(20);
  });
};
const rejecting = (a: ReturnType<typeof api>) => {
  a.machines.command = async () => {
    throw new Error("nope");
  };
  return a;
};
const failedState = (retryable: boolean, state = "failed") => ({ state, error: { code: "x", message: "broke", retryable } });
const alerts = (host: Element) => [...host.querySelectorAll("[role=alert]")].map(text);
const waiting = { state: "installing", phase: "waiting-idle", waitingOn: [{ wolf: "scout" }] };

describe("sidebar footer", () => {
  it("shows only the online count when everything is up to date", async () => {
    const { host } = await mount(api([row({ available: null })]));
    assert.equal(text(footer(host)), "4 of 5 online");
  });

  it("says Failed, naming the machine, and links to the Pack page", async () => {
    const { host } = await mount(api([row({ state: "failed" })]));
    assert.equal(text(footer(host)), "4 of 5 onlineFailed");
    assert.equal(link(host)!.getAttribute("aria-label"), "Failed: Update failed on mac");
    assert.equal(link(host)!.getAttribute("title"), "Failed: Update failed on mac");
  });

  it("says Failed for a rejected command until it is sent again", async () => {
    const a = rejecting(api([row()]));
    const { host } = await mount(a, true);
    await press(footer(host), /^Update$/);
    assert.equal(link(host)!.getAttribute("aria-label"), "Failed: mac: Update failed: nope");
    a.machines.command = () => new Promise(() => {});
    await confirmOnCard(host, "Update");
    assert.equal(link(host), null);
  });

  for (const [when, after, shows] of [
    ["the machine is up to date", [row({ available: null })], ""],
    ["its workerd is up to date, though another part is behind", [row({ available: null }), row({ name: "wolfd" })], "Update"],
    ["the machine has no rows any more", [], ""],
  ] as const) {
    it(`drops a rejected command's Failed once ${when}`, async () => {
      const rows: object[] = [row()];
      const view = await mount(rejecting(api(rows)));
      await press(footer(view.host), /^Update$/);
      assert.ok(link(view.host));
      rows.splice(0, rows.length, ...after);
      await reload(view);
      assert.equal(text(footer(view.host)), `4 of 5 online${shows}`);
    });
  }

  it("leaves an offline machine's failure out", async () => {
    const rows = [row({ state: "failed", online: false }), row({ machine: "pc" })];
    const { host } = await mount(api(rows, [{ id: "mac", link: "offline", updateState: failedState(true) }, { id: "pc" }]));
    assert.equal(text(footer(host)), "4 of 5 onlineUpdate");
  });

  it("leaves a rejected command out once its machine is offline", async () => {
    const rows = [row()];
    const hosts: Host[] = [{ id: "mac" }, { id: "pc" }];
    const view = await mount(rejecting(api(rows, hosts)));
    await press(footer(view.host), /^Update$/);
    assert.ok(link(view.host));
    hosts[0]!.link = "offline";
    rows.splice(0, 1, row({ online: false }), row({ machine: "pc" }));
    await reload(view);
    assert.equal(text(footer(view.host)), "4 of 5 onlineUpdate");
  });

  it("keeps Failed ahead of a ready Update when the failure can be retried", async () => {
    const rows = [row({ state: "failed" }), row({ machine: "pc" })];
    const { host } = await mount(api(rows, [{ id: "mac", updateState: failedState(true) }, { id: "pc" }]));
    assert.equal(text(footer(host)), "4 of 5 onlineFailed");
  });

  it("offers Update for another machine when no failure can be retried", async () => {
    const rows = [row({ state: "failed" }), row({ name: "wolfd" }), row({ machine: "pc" })];
    const a = api(rows, [{ id: "mac", updateState: failedState(false) }, { id: "pc" }]);
    const { host } = await mount(a);
    await press(footer(host), /^Update$/);
    assert.deepEqual(a.sent, [{ path: { id: "pc" }, body: { kind: "update.run", args: {} } }]);
    assert.equal(text(footer(host)), "4 of 5 onlineUpdating…");
  });

  it("says Failed for an idle machine that reports an error, until Retry", async () => {
    const a = api([row({ state: "idle" })], [{ id: "mac", updateState: failedState(true, "idle") }]);
    const { host } = await mount(a, true);
    assert.equal(text(footer(host)), "4 of 5 onlineFailed");
    await confirmOnCard(host, "Retry");
    assert.equal(link(host), null);
    assert.deepEqual(a.sent, [{ path: { id: "mac" }, body: { kind: "update.run", args: { clearFailed: true } } }]);
  });

  it("hides a failure while that machine's retry runs", async () => {
    const { host } = await mount(api([row({ state: "failed" })], [{ id: "mac", updateState: failedState(true) }]), true);
    assert.ok(link(host));
    await confirmOnCard(host, "Retry");
    assert.equal(link(host), null);
  });

  for (const link_ of ["online", "offline"]) {
    it(`does not repeat an ${link_} machine's failure above its card`, async () => {
      const { host } = await mount(api([row({ state: "failed" })], [{ id: "mac", link: link_, updateState: failedState(true) }]), true);
      assert.match(text(host), /Update failed/);
      assert.deepEqual(alerts(host), []);
    });
  }

  it("keeps the word when a refresh fails, and shows Couldn't refresh only without one", async () => {
    const rows = [row()];
    const a = api(rows);
    const view = await mount(a);
    a.presence.get = async () => {
      throw new Error("down");
    };
    await reload(view);
    assert.equal(text(footer(view.host)), "4 of 5 onlineUpdate");
    rows[0] = row({ available: null });
    await reload(view);
    assert.equal(text(footer(view.host)), "4 of 5 onlineCouldn't refreshRetry");
  });

  it("names a hub failure on the Pack page, where no machine card would", async () => {
    const { host } = await mount(api([row({ name: "hubd", machine: null, state: "failed" })]), true);
    assert.equal(link(host)!.getAttribute("aria-label"), "Failed: Update failed on the hub (hubd)");
    assert.match(text(host), /hubd on the hub: update failed/);
  });

  it("offers Update for a machine that gave up on busy wolves, even while another still waits", async () => {
    const blocked = { state: "idle", blocked: "stays", waitingOn: [{ wolf: "scout" }] };
    const a = api(
      [row({ state: "idle" }), row({ machine: "pc", state: "installing" })],
      [
        { id: "mac", updateState: blocked },
        { id: "pc", updateState: waiting },
      ],
    );
    const { host } = await mount(a);
    assert.equal(text(footer(host)), "4 of 5 onlineUpdate");
    await act(async () => {
      button(host, /^Update$/)!.click();
      await tick();
    });
    assert.deepEqual(a.sent, [{ path: { id: "mac" }, body: { kind: "update.run", args: {} } }]);
  });

  it("says Updating while an update runs", async () => {
    const { host } = await mount(api([row({ state: "installing" })]));
    assert.equal(text(footer(host)), "4 of 5 onlineUpdating…");
  });

  it("says Waiting, naming who is waited for, when an update only waits for busy wolves", async () => {
    const { host } = await mount(api([row({ state: "installing" })], [{ id: "mac", updateState: waiting }]));
    assert.equal(text(footer(host)), "4 of 5 onlineWaiting");
    assert.equal(link(host)!.getAttribute("aria-label"), "Waiting for scout on mac");
  });

  it("names each waited-for wolf once, then how many more", async () => {
    const state = { ...waiting, waitingOn: [{ wolf: "scout" }, { wolf: "scout" }, { wolf: "ranger" }], waitingMore: 2 };
    const { host } = await mount(api([row({ state: "installing" })], [{ id: "mac", updateState: state }]));
    assert.equal(link(host)!.getAttribute("aria-label"), "Waiting for scout, ranger and 2 more on mac");
  });

  it("shows a load error with Retry, and Retry loads the pack", async () => {
    let fail = true;
    const a = api([]);
    a.presence.get = async () => {
      if (fail) throw new Error("down");
      return presence([]);
    };
    const { host } = await mount(a);
    assert.match(text(footer(host)), /Could not load the pack/);
    fail = false;
    await act(async () => {
      button(host, /^Retry$/)!.click();
      await tick();
    });
    assert.equal(text(footer(host)), "4 of 5 online");
  });
});

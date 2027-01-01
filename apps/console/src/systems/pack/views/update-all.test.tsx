/** Seam: Update everything and the sidebar footer button as rendered: labels, the lock while machines update, and the commands they send. */
import { button, mountView, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { act } from "react";

const { UpdateEverything } = await import("./update-all.tsx");
const { SidebarFooter } = await import("./sidebar-footer.tsx");
const { MachinesSection } = await import("./sections.tsx");
const { clearAllSent } = await import("../update-sent.ts");
const { clearAllPendingUpdates } = await import("../pending-update.ts");
const { UPDATE_RUN_TIMEOUT_MS } = await import("../model/update-all.ts");

afterEach(() => {
  unmountView();
  clearAllSent();
  clearAllPendingUpdates();
  mock.timers.reset();
});

type Row = Record<string, unknown> & { machine: string; name: string; available: string | null; state: string | null };
const row = (machine: string, name = "workerd", o: Partial<Row> = {}): Row => ({
  name,
  machine,
  channel: "stable",
  current: "0.1.0",
  available: "0.2.0",
  notesUrl: null,
  state: null,
  online: true,
  commands: ["update.run"],
  ...o,
});
const done = { available: null, current: "0.2.0" };

function fake(rows: Row[]) {
  // `reply` is what the hub answers a command with; `behind` shapes the machine as its own card reads it.
  const state = {
    rows,
    sent: [] as { path: { id: string }; body: unknown }[],
    reply: async (): Promise<Record<string, unknown>> => ({ ok: true }),
    machine: {} as Record<string, unknown>,
  };
  const ids = [...new Set(rows.map((r) => r.machine))];
  const api = {
    updates: { get: async () => ({ channel: "stable", checkedAt: null, outdated: true, components: state.rows }) },
    machines: {
      list: async () => ({ etag: "e", machines: ids.map((id) => ({ name: id, link: "online", roles: [], versions: {}, bundle: true, busyWolves: 0 })) }),
      command: async (a: { path: { id: string }; body: unknown }) => {
        state.sent.push(a);
        return state.reply();
      },
    },
    presence: {
      get: async () => ({
        machines: ids.map((id) => ({
          id,
          machine: id,
          link: "online",
          at: 0,
          ageS: 0,
          versions: {},
          entries: [{ machine: id, kind: "workerd", id: "workerd", ...state.machine }],
        })),
        wolves: [],
        consoles: [],
        hub: { machine: ids[0], entry: { machine: "hub", kind: "hubd", id: "hubd" } },
      }),
    },
  };
  return { state, api };
}

const settle = () =>
  act(async () => {
    await tick();
    await tick();
  });
const click = async (el: Element) => {
  await act(async () => {
    (el as HTMLButtonElement).click();
  });
  await settle();
};
async function mount(f: ReturnType<typeof fake>, cards = false) {
  const view = await mountView(
    <>
      <UpdateEverything />
      <SidebarFooter online={1} total={1} />
      {cards ? <MachinesSection /> : null}
    </>,
    { hash: "#/", api: f.api },
  );
  await settle();
  const refetch = async () => {
    await act(async () => {
      await view.queryClient.invalidateQueries();
    });
    await settle();
  };
  const everything = () => view.host.querySelector("button") as HTMLButtonElement;
  const sidebar = () => view.host.querySelector("[data-testid=pack-update-button]") as HTMLButtonElement;
  const card = (id = "alpha") => view.host.querySelector(`[data-testid=machine-update-${id}]`) as HTMLElement;
  return { ...view, everything, sidebar, card, refetch };
}

describe("update everything", () => {
  it("asks 'Confirm: update 2 machines' and stays 'Updating…' until both are done or failed; only the failed one can be sent again", async () => {
    const f = fake([row("alpha"), row("server-1")]);
    const v = await mount(f);
    assert.equal(v.everything().textContent, "Update everything (2)");
    await click(v.everything());
    const confirm = button(v.host, /^Confirm: update 2 machines$/)!;
    assert.equal(confirm.getAttribute("title"), "alpha, server-1");
    await click(confirm);
    assert.equal(f.state.sent.length, 2);
    assert.equal(v.everything().textContent, "Updating…");
    assert.equal(v.everything().disabled, true);
    assert.equal(v.sidebar().textContent, "Updating…", "the sidebar shares the lock");
    assert.equal(v.sidebar().disabled, true);

    f.state.rows = [row("alpha", "workerd", done), row("server-1")];
    await v.refetch();
    assert.equal(v.everything().textContent, "Updating…");

    f.state.rows = [row("alpha", "workerd", done), row("server-1", "workerd", { state: "failed" })];
    await v.refetch();
    assert.equal(v.everything().textContent, "Update everything (1)");
    await click(v.everything());
    await click(button(v.host, /^Confirm: update 1 machine$/)!);
    assert.deepEqual(
      f.state.sent.slice(2).map((s) => s.path.id),
      ["server-1"],
    );
    assert.equal(v.everything().textContent, "Updating…", "the old failure does not release the new send");
  });
});

describe("pack header update", () => {
  it("sends one command for a machine with three rows behind, once for two fast clicks, and locks Update everything", async () => {
    const f = fake([row("alpha", "workerd"), row("alpha", "hubd"), row("alpha", "console")]);
    const v = await mount(f);
    const head = v.sidebar();
    await act(async () => {
      head.click();
      head.click();
    });
    await settle();
    assert.deepEqual(f.state.sent, [{ path: { id: "alpha" }, body: { kind: "update.run", args: {} } }]);
    assert.equal(v.sidebar().textContent, "Updating…");
    assert.equal(v.sidebar().disabled, true);
    assert.equal(v.everything().textContent, "Updating…");
    assert.equal(v.everything().disabled, true);
  });
});

const hang = () => new Promise<Record<string, unknown>>(() => {});

describe("one lock for every update button", () => {
  it("unlocks a machine whose command the hub rejected, shows why, and can send it again", async () => {
    const f = fake([row("alpha")]);
    f.state.reply = async () => ({ ok: false, code: "internal", message: "disk full" });
    const v = await mount(f, true);
    await click(v.everything());
    await click(button(v.host, /^Confirm: update 1 machine$/)!);
    assert.match(v.host.querySelector("[data-testid=machine-card-alpha]")!.textContent!, /Failed.*disk full/);
    assert.equal(v.everything().textContent, "Update everything (1)");
    await click(v.everything());
    await click(button(v.host, /^Confirm: update 1 machine$/)!);
    assert.equal(f.state.sent.length, 2);
  });

  it("locks the machine card's Update once Update everything has sent", async () => {
    const f = fake([row("alpha")]);
    f.state.reply = hang;
    const v = await mount(f, true);
    await click(v.everything());
    await click(button(v.host, /^Confirm: update 1 machine$/)!);
    assert.ok(!button(v.card(), /^Update$/), "the card offers no second Update");
    assert.equal(button(v.card(), /^Updating…$/)!.disabled, true);
  });

  it("locks Update everything and the sidebar button once the card has sent", async () => {
    const f = fake([row("alpha")]);
    f.state.reply = hang;
    const v = await mount(f, true);
    await click(button(v.card(), /^Update$/)!);
    await click(button(v.card(), /^Confirm/)!);
    assert.equal(f.state.sent.length, 1);
    assert.equal(v.everything().textContent, "Updating…");
    assert.equal(v.everything().disabled, true);
    assert.equal(v.sidebar().disabled, true);
  });

  it("still sends Restart now while the machine is locked and waiting for idle wolves", async () => {
    const f = fake([row("alpha")]);
    const v = await mount(f, true);
    await click(v.everything());
    await click(button(v.host, /^Confirm: update 1 machine$/)!);
    f.state.machine = { updateState: { state: "installing", phase: "waiting-idle", pendingIdle: true } };
    f.state.rows = [row("alpha", "workerd", { state: "installing" })];
    await v.refetch();
    assert.equal(v.everything().disabled, true);
    await click(button(v.card(), /^Restart now$/)!);
    await click(button(v.card(), /^Confirm/)!);
    assert.deepEqual(f.state.sent[1], { path: { id: "alpha" }, body: { kind: "update.run", args: { force: true } } });
  });
});

/** Moves the mocked clock, then lets answers and renders land. Enable the mock after mounting: `tick` needs real timers. */
const advance = async (ms: number) => {
  for (const step of [ms, 1, 1, 1, 1, 1]) {
    await act(async () => {
      mock.timers.tick(step);
      await new Promise(setImmediate);
    });
  }
};
const fakeClock = () => mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
const press = async (el: Element) => {
  await act(async () => (el as HTMLButtonElement).click());
  await advance(1);
};
const sendAll = async (v: Awaited<ReturnType<typeof mount>>) => {
  await press(v.everything());
  await press(button(v.host, /^Confirm: update 1 machine$/)!);
};
const assertUnlocked = (v: Awaited<ReturnType<typeof mount>>) => {
  assert.equal(v.everything().textContent, "Update everything (1)");
  assert.equal(v.everything().disabled, false);
  assert.equal(v.sidebar().disabled, false);
};

describe("a lock does not outlast its send", () => {
  it("unlocks after the cap when the command request never settles, and ignores its late answer once sent again", async () => {
    const f = fake([row("alpha")]);
    let lateAnswer!: (r: Record<string, unknown>) => void;
    f.state.reply = () => new Promise((r) => (lateAnswer = r));
    const v = await mount(f, true);
    fakeClock();
    await sendAll(v);
    assert.equal(v.everything().textContent, "Updating…");
    await advance(UPDATE_RUN_TIMEOUT_MS + 10);
    assertUnlocked(v);
    const first = lateAnswer;
    f.state.reply = hang;
    await press(button(v.card(), /^Update$/)!);
    await press(button(v.card(), /^Confirm/)!);
    assert.equal(f.state.sent.length, 2);
    await act(async () => first({ ok: false, code: "internal", message: "late" }));
    await advance(1);
    assert.equal(v.everything().textContent, "Updating…", "the late refusal does not release the second send");
  });

  it("does not send an expired queued command once the hung one before it answers", async () => {
    const f = fake([row("alpha"), row("server-1")]);
    let answer!: (r: Record<string, unknown>) => void;
    f.state.reply = () => new Promise((r) => (answer = r));
    const v = await mount(f);
    fakeClock();
    await press(v.everything());
    await press(button(v.host, /^Confirm: update 2 machines$/)!);
    await advance(UPDATE_RUN_TIMEOUT_MS + 10);
    await act(async () => answer({ ok: true }));
    await advance(1);
    assert.deepEqual(
      f.state.sent.map((s) => s.path.id),
      ["alpha"],
    );
  });

  it("unlocks after UPDATE_RUN_TIMEOUT_MS when an accepted run never finishes", async () => {
    const f = fake([row("alpha")]);
    const v = await mount(f);
    fakeClock();
    await sendAll(v);
    assert.equal(v.everything().textContent, "Updating…");
    await advance(UPDATE_RUN_TIMEOUT_MS + 10);
    assertUnlocked(v);
  });

  it("unlocks 90 s after the send when only the old failure is still there", async () => {
    const f = fake([row("alpha", "workerd", { state: "failed" })]);
    const v = await mount(f);
    fakeClock();
    await sendAll(v);
    assert.equal(v.everything().textContent, "Updating…");
    await advance(90_010);
    assert.equal(v.everything().textContent, "Update everything (1)");
  });

  it("leaves Roll back usable while the machine is locked", async () => {
    const f = fake([row("alpha", "workerd", { commands: ["update.run", "update.rollback"] })]);
    f.state.machine = { commands: ["update.run", "update.rollback"], updateState: { state: "idle", previous: "0.1.0" } };
    f.state.reply = hang;
    const v = await mount(f, true);
    await click(v.everything());
    await click(button(v.host, /^Confirm: update 1 machine$/)!);
    assert.equal(button(v.card(), /^Roll back to v0\.1\.0$/)!.disabled, false);
  });
});

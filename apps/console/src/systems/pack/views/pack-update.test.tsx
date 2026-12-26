/** Seam: Pack update UI: header button (Update / Reload / Updating…), the quiet line, a failed machine row with Retry (update.run clearFailed) and the desktop app row. */
import { mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { act } from "react";

const mem = new Map<string, string>();
Object.assign(window, {
  localStorage: {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
    clear: () => mem.clear(),
  },
});

const { AppUpdateRow, StaleBuildWatch } = await import("./pack-update.tsx");
const { clearAllSent } = await import("../update-sent.ts");
const { PackPanel } = await import("./pack-panel.tsx");
const { AppBridgeContext } = await import("../../../shared/shell/app-bridge.ts");

afterEach(() => {
  unmountView();
  mem.clear();
  clearAllSent();
  mock.timers.reset();
});

type Row = {
  name: string;
  machine: string | null;
  channel: "stable";
  current: string;
  available: string | null;
  notesUrl: null;
  state: string | null;
  online: boolean;
  commands: string[];
};
const row = (o: Partial<Row>): Row => ({
  name: "workerd",
  machine: "mac",
  channel: "stable",
  current: "0.1.0",
  available: null,
  notesUrl: null,
  state: null,
  online: true,
  commands: ["update.run"],
  ...o,
});
function api(rows: Row[]) {
  const sent: unknown[] = [];
  return {
    sent,
    api: {
      updates: {
        get: async () => ({
          channel: "stable",
          checkedAt: null,
          outdated: true,
          components: rows,
        }),
      },
      machines: {
        command: async (a: unknown) => {
          sent.push(a);
          return { ok: true, result: { ok: true } };
        },
      },
    },
  };
}
const by = (host: Element, re: RegExp) => [...host.querySelectorAll("button")].find((b) => re.test(b.textContent ?? "")) as HTMLButtonElement | undefined;
const bridge = (seed: unknown, extra: object = {}) => ({
  onUpdateStatus: () => () => undefined,
  getUpdateState: async () => seed,
  installUpdate: () => undefined,
  ...extra,
});
const withBridge = (b: unknown) => (
  <AppBridgeContext.Provider value={b as never}>
    <AppUpdateRow />
  </AppBridgeContext.Provider>
);

describe("updates demo flag", () => {
  it("reads the demo flag in dev and ignores it in production builds", async () => {
    const { updatesDemoOn } = await import("../../../shared/app/updates-demo.ts");
    mem.set("wolfpack.dev.updatesDemo", "1");
    const env = process.env as Record<string, string | undefined>;
    const prev = env.NODE_ENV;
    try {
      env.NODE_ENV = "development";
      assert.equal(updatesDemoOn(), true);
      env.NODE_ENV = "production";
      assert.equal(updatesDemoOn(), false);
    } finally {
      env.NODE_ENV = prev;
    }
  });
});

const presence = {
  machines: [
    {
      id: "mac-a",
      machine: "laptop-a",
      link: "online",
      at: 0,
      ageS: 0,
      versions: {},
      entries: [
        {
          machine: "laptop-a",
          kind: "workerd",
          id: "mac-a",
          load: { cpuPct: 5, memPct: 5, memTotalMb: 1000, diskPct: 5 },
        },
      ],
    },
  ],
  wolves: [],
  consoles: [],
  hub: {
    machine: "mac-a",
    entry: { machine: "hub", kind: "hubd", id: "hubd" },
  },
};
const withPresence = (h: ReturnType<typeof api>) => ({
  ...h.api,
  presence: { get: async () => presence },
});
const fold = (host: Element) => host.querySelector("[data-testid=pack-panel] button[aria-expanded]") as HTMLElement;
const headBtn = (host: Element) => host.querySelector("[data-testid=pack-update-button]") as HTMLButtonElement | null;
const settle = () =>
  act(async () => {
    await tick();
    await tick();
  });

describe("pack update", () => {
  it("the header offers Update when a pack update is ready, runs it on click and does not fold Pack", async () => {
    const h = api([row({ available: "0.5.2", current: "0.5.1" })]);
    const { host } = await mountView(
      <>
        <StaleBuildWatch build={{ loaded: null, load: async () => null }} />
        <PackPanel />
      </>,
      { hash: "#/", api: withPresence(h) },
    );
    await settle();
    assert.equal(headBtn(host)!.textContent, "Update");
    assert.equal(fold(host).getAttribute("aria-expanded"), "false");
    await act(async () => {
      headBtn(host)!.click();
      await tick();
    });
    assert.equal(fold(host).getAttribute("aria-expanded"), "false");
    assert.deepEqual(
      h.sent.map((x) => (x as { body: unknown }).body),
      [{ kind: "update.run", args: {} }],
    );
  });

  it("the header offers Reload when the deployed build id changed on focus, and nothing when it is unchanged", async () => {
    const stale = await mountView(
      <>
        <StaleBuildWatch build={{ loaded: "a", load: async () => "b" }} />
        <PackPanel />
      </>,
      { hash: "#/", api: withPresence(api([])) },
    );
    await settle();
    assert.equal(headBtn(stale.host)!.textContent, "Reload");
    unmountView();
    const none = await mountView(
      <>
        <StaleBuildWatch build={{ loaded: "a", load: async () => "a" }} />
        <PackPanel />
      </>,
      { hash: "#/", api: withPresence(api([])) },
    );
    await settle();
    assert.equal(headBtn(none.host), null);
  });

  it("an installing machine turns the header button into a disabled Updating…", async () => {
    const { host } = await mountView(
      <>
        <StaleBuildWatch build={{ loaded: null, load: async () => null }} />
        <PackPanel />
      </>,
      {
        hash: "#/",
        api: withPresence(api([row({ state: "installing", available: "0.2.0" })])),
      },
    );
    await settle();
    assert.equal(headBtn(host)!.textContent, "Updating…");
    assert.equal(headBtn(host)!.disabled, true);
    assert.equal(headBtn(host)!.getAttribute("aria-busy"), "true");
    assert.ok(headBtn(host)!.querySelector("[data-spinner]"), "a loader spins beside the label");
  });

  it("an open Pack shows the quiet line and a failed machine's row says update failed with Retry (clearFailed)", async () => {
    const h = api([row({ state: "failed", available: "0.2.0", machine: "mac-a" })]);
    const { host } = await mountView(
      <>
        <StaleBuildWatch build={{ loaded: null, load: async () => null }} />
        <PackPanel />
      </>,
      { hash: "#/", api: withPresence(h) },
    );
    await settle();
    assert.equal(host.querySelector("[data-testid=pack-update-line]"), null, "closed Pack has no line");
    await act(async () => {
      fold(host).click();
      await tick();
    });
    await settle();
    assert.match(text(host.querySelector("[data-testid=pack-update-line]")!), /0\.2\.0 ready/);
    const failed = host.querySelector("[data-testid=pack-machine-update-failed]")!;
    assert.match(text(failed), /update failed/);
    await act(async () => {
      by(failed as Element, /Retry/)!.click();
      await tick();
    });
    assert.deepEqual((h.sent[0] as { body: unknown }).body, {
      kind: "update.run",
      args: { clearFailed: true },
    });
    assert.equal(
      host.querySelector("[data-testid=pack-update-line]")!.textContent!.includes("update failed"),
      false,
      "a mapped failure stays off the quiet line",
    );
  });

  it("a hubd failure (no machine) shows on the row of the machine that hosts the hub", async () => {
    const h = api([row({ name: "hubd", machine: null, state: "failed", available: "0.2.0" })]);
    const { host } = await mountView(
      <>
        <StaleBuildWatch build={{ loaded: null, load: async () => null }} />
        <PackPanel />
      </>,
      { hash: "#/", api: withPresence(h) },
    );
    await settle();
    await act(async () => {
      fold(host).click();
      await tick();
    });
    await settle();
    const failed = host.querySelector("[data-testid=pack-machine-update-failed]")!;
    assert.match(text(failed), /update failed/);
    assert.equal(by(failed, /Retry/), undefined, "a hub row has no retry path, so no Retry");
  });

  it("a folded Pack shows a destructive Retry for a failed machine and only a dot for a failed hub row", async () => {
    const h = api([row({ state: "failed", available: "0.2.0", machine: "mac-a" })]);
    const m = await mountView(<PackPanel />, {
      hash: "#/",
      api: withPresence(h),
    });
    await settle();
    assert.equal(headBtn(m.host)!.textContent, "Retry");
    assert.match(headBtn(m.host)!.className, /text-destructive/);
    await act(async () => {
      headBtn(m.host)!.click();
      await tick();
    });
    assert.deepEqual((h.sent[0] as { body: unknown }).body, {
      kind: "update.run",
      args: { clearFailed: true },
    });
    unmountView();
    const hub = await mountView(<PackPanel />, {
      hash: "#/",
      api: withPresence(
        api([
          row({
            name: "hubd",
            machine: null,
            state: "failed",
            available: "0.2.0",
          }),
        ]),
      ),
    });
    await settle();
    assert.equal(headBtn(hub.host), null);
    assert.equal(hub.host.querySelector("[data-testid=pack-update-failed-dot]")!.getAttribute("title"), "Update failed");
  });

  it("a rejected Retry shows its error on that machine's row", async () => {
    const h = api([row({ state: "failed", available: "0.2.0", machine: "mac-a" })]);
    h.api.machines.command = async () => {
      throw new Error("link down");
    };
    const { host } = await mountView(<PackPanel />, { hash: "#/", api: withPresence(h) });
    await settle();
    await act(async () => {
      fold(host).click();
      await tick();
    });
    await settle();
    await act(async () => {
      by(host.querySelector("[data-testid=pack-machine-update-failed]")!, /Retry/)!.click();
      await tick();
    });
    await settle();
    assert.match(text(host.querySelector("[data-testid=pack-machine-error]")!), /Update failed: .*link down/);
  });

  it("a folded Pack with a ready update and a failed machine shows a failure dot beside Update", async () => {
    const h = api([row({ available: "0.5.2", machine: "mac-a" }), row({ name: "wolfd", state: "failed", available: "0.5.2", machine: "mac-a" })]);
    const { host } = await mountView(<PackPanel />, { hash: "#/", api: withPresence(h) });
    await settle();
    assert.equal(headBtn(host)!.textContent, "Update");
    assert.equal(host.querySelector("[data-testid=pack-update-failed-dot]")!.getAttribute("title"), "An update failed");
  });

  it("the app row shows download percent, offers install when ready, and hides a quiet failure", async () => {
    const empty = api([]).api;
    const dl = await mountView(withBridge(bridge({ type: "progress", percent: 42 })), { hash: "#/", api: empty });
    assert.match(text(dl.host), /Downloading 42%/);
    unmountView();
    let installed = 0;
    const ready = await mountView(
      withBridge(
        bridge(
          { type: "downloaded", version: "0.4.2" },
          {
            installUpdate: () => {
              installed++;
            },
          },
        ),
      ),
      { hash: "#/", api: empty },
    );
    await act(async () => {
      by(ready.host, /Update now/)!.click();
      await tick();
    });
    await act(async () => {
      by(ready.host, /Update now/)!.click();
      await tick();
    });
    assert.equal(installed, 1, "a second click does not install twice");
    unmountView();
    const quiet = await mountView(
      withBridge(
        bridge({
          type: "error",
          message: "net::ERR_INTERNET_DISCONNECTED",
          background: true,
        }),
      ),
      {
        hash: "#/",
        api: empty,
      },
    );
    assert.equal(quiet.host.querySelector("[data-testid=app-update-row]"), null);
    unmountView();
    const loud = await mountView(withBridge(bridge({ type: "error", message: "boom" }, { checkForUpdates: async () => ({ ok: true }) })), {
      hash: "#/",
      api: empty,
    });
    assert.ok(loud.host.querySelector("[data-testid=app-update-row]"));
    assert.ok(by(loud.host, /Retry/));
  });

  it("the app row heads with 'This app:' in remote mode", async () => {
    const { host } = await mountView(withBridge(bridge({ type: "progress", percent: 5 }, { remote: true })), { hash: "#/", api: api([]).api });
    assert.match(text(host), /This app: Downloading 5%/);
  });
});

describe("app Update now", () => {
  for (const [name, settles] of [
    ["the install call fails", true],
    ["the bridge returns nothing and nothing changes", false],
  ] as const) {
    it(`installs once per double click, and again after ${name}`, async () => {
      let installed = 0;
      const installUpdate = () => {
        installed++;
        return settles ? Promise.reject(new Error("no")) : undefined;
      };
      const v = await mountView(withBridge(bridge({ type: "downloaded", version: "0.4.2" }, { installUpdate })), { hash: "#/", api: {} });
      const now = [...v.host.querySelectorAll("button")].find((b) => /Update now/.test(b.textContent ?? ""))!;
      mock.timers.enable({ apis: ["setTimeout"] });
      await act(async () => {
        now.click();
        now.click();
      });
      assert.equal(installed, 1);
      await act(async () => {
        mock.timers.tick(10_000);
      });
      await act(async () => now.click());
      assert.equal(installed, 2);
    });
  }
});

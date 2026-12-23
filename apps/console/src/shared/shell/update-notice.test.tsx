/** Seam: the sidebar update notice: failed/installing cards, Retry (update.run clearFailed) and the desktop app row (UP-01.1 to UP-01.4, UP-01.8, UP-01.9). */
import { mountView, text, tick, unmountView } from "../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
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

const { UpdateNotice } = await import("./update-notice.tsx");
const { AppBridgeContext } = await import("./app-bridge.ts");

afterEach(() => {
  unmountView();
  mem.clear();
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
      updates: { get: async () => ({ channel: "stable", checkedAt: null, outdated: true, components: rows }) },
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
    <UpdateNotice />
  </AppBridgeContext.Provider>
);

describe("updates demo flag", () => {
  it("is read in dev and ignored in production builds", async () => {
    const { updatesDemoOn } = await import("../app/updates-demo.ts");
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

describe("build id", () => {
  it("flags a deployed build that differs from the loaded one, never on a failed fetch", async () => {
    const { buildChanged } = await import("../app/updates-model.ts");
    assert.equal(buildChanged("abc", "def"), true);
    assert.equal(buildChanged("abc", "abc"), false);
    assert.equal(buildChanged("abc", null), false);
  });
  it("shows the reload bar when the fetched id differs", async () => {
    const { ReloadPrompt } = await import("./reload-prompt.tsx");
    const { host } = await mountView(<ReloadPrompt loaded="abc" load={async () => "def"} />, { hash: "#/", api: api([]).api });
    await act(async () => {
      await tick();
    });
    assert.match(text(host), /New console is live/);
    unmountView();
    const same = await mountView(<ReloadPrompt loaded="abc" load={async () => "abc"} />, { hash: "#/", api: api([]).api });
    await act(async () => {
      await tick();
    });
    assert.equal(same.host.querySelector("[data-testid=reload-prompt]"), null);
  });
});

describe("update notice", () => {
  it("a failed machine shows Retry (not Update now) and Retry sends update.run with clearFailed", async () => {
    const h = api([row({ state: "failed", available: "0.2.0" })]);
    const { host } = await mountView(withBridge(null), { hash: "#/", api: h.api });
    assert.match(text(host), /workerd · mac 0.1.0 → 0.2.0[\s\S]*Update failed/);
    assert.equal(by(host, /Update all/), undefined);
    await act(async () => {
      by(host, /Retry/)!.click();
      await tick();
    });
    assert.deepEqual((h.sent[0] as { body: unknown }).body, { kind: "update.run", args: { component: "workerd", clearFailed: true } });
  });

  it("groups every machine into one card titled with the release and Update all skips machines that cannot update now", async () => {
    const h = api([
      row({ name: "console", machine: null, available: "0.5.2", current: "0.5.1", commands: [] }),
      row({ available: "0.5.2", current: "0.5.1" }),
      row({ name: "hubd", machine: "hub", available: "0.5.2", current: "0.5.1", online: false }),
    ]);
    const { host } = await mountView(withBridge(null), { hash: "#/", api: h.api });
    assert.equal(host.querySelectorAll("[data-testid=update-card]").length, 1);
    assert.match(text(host), /Wolfpack 0\.5\.2 is ready/);
    assert.match(text(host), /console · hub 0\.5\.1 → 0\.5\.2/);
    await act(async () => {
      by(host, /Update all/)!.click();
      await tick();
    });
    assert.deepEqual(
      h.sent.map((x) => (x as { path: { id: string } }).path.id),
      ["mac"],
    );
    assert.deepEqual(
      [...host.querySelectorAll("[data-testid=update-skip]")].map((e) => e.textContent),
      ["Updates from Pack > Machines", "Offline"],
    );
  });

  it("dismissal holds for one release and a newer release shows again", async () => {
    const first = await mountView(withBridge(null), { hash: "#/", api: api([row({ available: "0.5.2" })]).api });
    await act(async () => {
      (first.host.querySelector("[aria-label=Dismiss]") as HTMLElement).click();
      await tick();
    });
    assert.equal(first.host.querySelector("[data-testid=update-card]"), null);
    unmountView();
    assert.equal(
      (await mountView(withBridge(null), { hash: "#/", api: api([row({ available: "0.5.2" })]).api })).host.querySelector("[data-testid=update-card]"),
      null,
    );
    unmountView();
    assert.ok((await mountView(withBridge(null), { hash: "#/", api: api([row({ available: "0.5.3" })]).api })).host.querySelector("[data-testid=update-card]"));
  });

  it("an installing machine shows the installing label", async () => {
    const { host } = await mountView(withBridge(null), { hash: "#/", api: api([row({ state: "installing" })]).api });
    assert.match(text(host), /Installing…/);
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
    assert.equal(installed, 1);
    unmountView();
    const quiet = await mountView(withBridge(bridge({ type: "error", message: "net::ERR_INTERNET_DISCONNECTED", background: true })), {
      hash: "#/",
      api: empty,
    });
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

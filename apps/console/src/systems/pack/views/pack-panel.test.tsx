/** Seam: the sidebar Pack panel, mounted on a fake presence answer (rows, heat, fold and its persistence, error + Retry). */
import { button, fakeHub, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { V1ClientError } from "@wolfpack/client/browser";
import { act } from "react";

const mem = new Map<string, string>();
Object.assign(window, {
  localStorage: {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
  },
});
const { PackPanel } = await import("./pack-panel.tsx");
import { typeSupported } from "../../../shared/events/capabilities.ts";
const { resetOldHub } = await import("../service.ts");

afterEach(() => {
  mock.timers.reset();
  resetOldHub();
  unmountView();
  mem.clear();
});

const load = (cpuPct: number, memPct: number, diskPct: number) => ({
  cores: 8,
  cpuPct,
  memPct,
  memUsedMb: 8000,
  memTotalMb: 16_000,
  diskPct,
  diskUsedGb: 1,
  diskTotalGb: 2,
});
const presence = {
  machines: [
    {
      id: "lap",
      machine: "laptop",
      link: "online",
      at: 0,
      ageS: 0,
      versions: {},
      entries: [
        { machine: "laptop", kind: "workerd", id: "lap", load: load(35, 72, 91) },
        { machine: "laptop", kind: "wolfd", id: "bear", parent: "lap", rssMb: 1600, tokens24h: { input: 1000, output: 234 } },
      ],
    },
    {
      id: "vps",
      machine: "vps",
      link: "online",
      at: 0,
      ageS: 0,
      versions: {},
      entries: [{ machine: "vps", kind: "workerd", id: "vps", load: load(10, 20, 40) }],
    },
  ],
  wolves: [{ machine: "lap", name: "bear", state: "online", threads: [] }],
  consoles: [],
  hub: { machine: "hub", entry: { machine: "hub", kind: "hubd", id: "hubd" } },
};
const api = (get: () => Promise<unknown>) => ({ presence: { get } });
const q = (host: Element, sel: string) => [...host.querySelectorAll(sel)];

describe("sidebar Pack panel", () => {
  it("shows each machine's load and heat, its wolf's memory and tokens, and disk only when hot", async () => {
    const { host } = await mountView(<PackPanel />, { hash: "#/", api: api(async () => presence) });
    await tick();
    const rows = q(host, '[data-testid="pack-machine"]');
    assert.deepEqual(
      rows.map((r) => r.getAttribute("data-heat")),
      ["warm", "ok"],
    );
    const meters = (r: Element) => q(r, '[role="meter"]').map((e) => e.getAttribute("aria-label"));
    assert.deepEqual(meters(rows[0]!), ["laptop CPU 35%", "laptop RAM 72%", "laptop disk 91%"]);
    assert.deepEqual(meters(rows[1]!), ["vps CPU 10%", "vps RAM 20%"]);
    const wolf = q(host, '[data-testid="pack-wolf"]')[0]!;
    assert.match(text(wolf), /bear.*1\.6G · 1\.2k/);
    assert.deepEqual(meters(wolf), ["bear memory, share of the machine", "bear: 1234 tokens in the last 24 h"]);
  });

  it("shows no figures for an online machine that reports no load", async () => {
    const old = { ...presence, machines: [{ ...presence.machines[1]!, entries: [{ machine: "vps", kind: "workerd", id: "vps" }] }] };
    const { host } = await mountView(<PackPanel />, { hash: "#/", api: api(async () => old) });
    await tick();
    assert.match(text(host), /vps/);
    assert.doesNotMatch(text(host), /CPU|RAM|offline/);
    assert.equal(q(host, '[role="meter"]').length, 0);
  });

  it("folds from the header, hides the rows, and remembers it", async () => {
    const { host } = await mountView(<PackPanel />, { hash: "#/", api: api(async () => presence) });
    await tick();
    await act(async () => {
      button(host, /Pack/)!.click();
      await tick();
    });
    assert.equal(q(host, '[data-testid="pack-machine"]').length, 0);
    assert.equal(mem.get("wolfpack:sidebar-pack-open"), "0");
  });

  it("shows the sample machines when wolfpack:pack-sample is 1, whatever the hub says", async () => {
    mem.set("wolfpack:pack-sample", "1");
    const { host } = await mountView(<PackPanel />, { hash: "#/", api: api(async () => ({ ...presence, machines: [] })) });
    await tick();
    assert.equal(q(host, '[data-testid="pack-machine"]').length, 3);
    assert.equal(q(host, '[data-testid="pack-wolf"]').length, 4);
  });

  it("shows an error with Retry, and Retry loads the rows", async () => {
    let fail = true;
    const { host } = await mountView(<PackPanel />, {
      hash: "#/",
      api: api(async () => {
        if (fail) throw new Error("down");
        return presence;
      }),
    });
    await tick();
    assert.match(text(host), /Could not load the pack/);
    fail = false;
    await act(async () => {
      button(host, /Retry/)!.click();
      await tick();
    });
    assert.equal(q(host, '[data-testid="pack-machine"]').length, 2);
  });
});

describe("Pack panel live-load watch", () => {
  const watchApi = (calls: string[], fail?: number) => ({
    presence: {
      get: async () => presence,
      watch: async (_a: unknown, o: { watchId: string }) => {
        calls.push(`PUT ${o.watchId}`);
        if (fail) throw new V1ClientError("not_found", "x", undefined, undefined, fail);
      },
      unwatch: async (_a: unknown, o: { watchId: string }) => void calls.push(`DELETE ${o.watchId}`),
    },
  });

  it("PUTs on mount and every 20 s with its watch id, and DELETEs on unmount", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    const calls: string[] = [];
    await mountView(<PackPanel />, { hash: "#/", api: watchApi(calls) });
    await tick();
    assert.equal(calls.length, 1);
    const id = calls[0]!.slice(4);
    assert.match(id, /^[A-Za-z0-9_-]{1,64}$/);
    await act(async () => mock.timers.tick(20_000));
    assert.deepEqual(calls, [`PUT ${id}`, `PUT ${id}`]);
    unmountView();
    assert.deepEqual(calls.at(-1), `DELETE ${id}`);
  });

  it("asks the event stream for presence.load only after a watch PUT succeeded", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    assert.equal(typeSupported("presence.load"), false);
    await mountView(<PackPanel />, { hash: "#/", api: watchApi([]) });
    await tick();
    assert.equal(typeSupported("presence.load"), true);
  });

  it("stops asking after an old hub answers 404", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    const calls: string[] = [];
    await mountView(<PackPanel />, { hash: "#/", api: watchApi(calls, 404) });
    await tick();
    await act(async () => mock.timers.tick(60_000));
    unmountView();
    assert.deepEqual(calls.length, 1, "one PUT, and no DELETE after the 404");
    assert.equal(typeSupported("presence.load"), false);
  });
});

describe("Pack panel live load points", () => {
  it("appends a presence.load point under the row whose machine name matches, and drops an unknown machine", async () => {
    const hub = fakeHub();
    const { host } = await mountView(<PackPanel />, { hash: "#/", hub, api: { presence: { get: async () => presence, watch: async () => {}, unwatch: async () => {} } } });
    await tick();
    const sparks = () => q(host, '[data-testid="pack-spark"]').length;
    assert.equal(sparks(), 0);
    const at = Date.now();
    const ev = (machine: string, t: number) => act(async () => hub.emit("pack.load", "presence.load", { machine, at: t, load: load(50, 60, 10) }));
    await ev("nobody", at);
    await ev("laptop", at + 1000);
    await ev("laptop", at + 2000);
    assert.equal(sparks(), 1);
  });
});

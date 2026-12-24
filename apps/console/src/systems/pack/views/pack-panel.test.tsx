/** Seam: the sidebar Pack panel, mounted on a fake presence answer (rows, heat, fold and its persistence, error + Retry). */
import { button, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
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

beforeEach(() => mem.set("wolfpack:sidebar-pack-open", "1"));
afterEach(() => {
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

  it("starts closed until the owner opens it", async () => {
    mem.clear();
    const { host } = await mountView(<PackPanel />, { hash: "#/", api: api(async () => presence) });
    await tick();
    assert.equal(q(host, '[data-testid="pack-machine"]').length, 0);
    await act(async () => {
      button(host, /Pack/)!.click();
      await tick();
    });
    assert.equal(q(host, '[data-testid="pack-machine"]').length, 2);
    assert.equal(mem.get("wolfpack:sidebar-pack-open"), "1");
  });

  it("counts the machines online in the header, even while folded", async () => {
    mem.clear();
    const down = { ...presence, machines: [presence.machines[0]!, { ...presence.machines[1]!, link: "offline" }] };
    const { host } = await mountView(<PackPanel />, { hash: "#/", api: api(async () => down) });
    await tick();
    assert.equal(text(q(host, '[data-testid="pack-live"]')[0]!), "1 live");
    assert.match(text(button(host, /Pack/)!), /24h/);
    assert.doesNotMatch(text(host), /mem · tok/);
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

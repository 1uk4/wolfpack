/** Seam: the sidebar Pack panel, mounted on a fake presence answer (rows, heat, fold and its persistence, error + Retry). */
import { button, location, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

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
const ss = new Map<string, string>();
Object.assign(window, {
  sessionStorage: {
    getItem: (k: string) => ss.get(k) ?? null,
    setItem: (k: string, v: string) => void ss.set(k, v),
    removeItem: (k: string) => void ss.delete(k),
  },
});
const { PackPanel } = await import("./pack-panel.tsx");
const { resetHistoryForTests } = await import("../model/load-history.ts");

beforeEach(() => {
  resetHistoryForTests();
});

afterEach(() => {
  unmountView();
  mem.clear();
  ss.clear();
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
        { machine: "laptop", kind: "wolfd", id: "scout", parent: "lap", rssMb: 1600, tokens24h: { input: 1000, output: 234 } },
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
  wolves: [{ machine: "lap", name: "scout", state: "online", threads: [] }],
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
    assert.match(text(wolf), /scout.*1\.6G · 1\.2k/);
    assert.deepEqual(meters(wolf), ["scout memory, share of the machine", "scout: 1,234 tokens in the last 24 h"]);
  });

  it("explains every figure with plain-language hover text", async () => {
    const { host } = await mountView(<PackPanel />, { hash: "#/", api: api(async () => presence) });
    await tick();
    const titles = (r: Element) => q(r, "[title]").map((e) => e.getAttribute("title"));
    const rows = q(host, '[data-testid="pack-machine"]');
    const t0 = titles(rows[0]!);
    assert.ok(t0.includes("CPU: 35% of the processor in use right now"));
    assert.ok(t0.includes("Memory: 72% of this machine's RAM in use"));
    assert.ok(t0.some((t) => /^Disk: 91% full \(/.test(t ?? "")));
    const tw = titles(q(host, '[data-testid="pack-wolf"]')[0]!);
    assert.ok(tw.some((t) => /^scout memory: 1\.6G, \d+% of this machine$/.test(t ?? "")));
    assert.ok(tw.includes("scout: 1,234 tokens in the last 24 h, bar relative to the busiest wolf"));
    assert.ok(tw.includes("Memory in use · tokens used in the last 24 h"));
    assert.ok(titles(host).some((t) => t?.startsWith("Per wolf: memory in use")));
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

  const withAt = (at: number) => ({ ...presence, machines: presence.machines.map((m) => ({ ...m, at })) });
  const spark = (host: Element) => q(host, '[data-testid="pack-spark"]').length;

  it("keeps the load line across folding and remounting the panel", async () => {
    const now = Date.now();
    let at = now - 30_000;
    const a = api(async () => withAt(at));
    let v = await mountView(<PackPanel />, { hash: "#/", api: a });
    await tick();
    assert.equal(spark(v.host), 0);
    unmountView();
    at = now;
    v = await mountView(<PackPanel />, { hash: "#/", api: a });
    await tick();
    assert.equal(spark(v.host), 2);
  });

  const histKey = () => `wolfpack:pack-load-history:${location.origin}`;
  const recent = () => {
    const now = Date.now();
    return [
      { at: now - 31 * 60_000, pct: 90 },
      { at: now - 60_000, pct: 40 },
      { at: now - 30_000, pct: 50 },
    ];
  };

  it("restores the load line from sessionStorage after a reload, and drops points older than 30 minutes", async () => {
    const pts = recent();
    ss.set(histKey(), JSON.stringify({ lap: pts, vps: pts.slice(0, 2) }));
    const { host } = await mountView(<PackPanel />, { hash: "#/", api: api(async () => withAt(1)) });
    await tick();
    assert.equal(spark(host), 1);
  });

  it("starts empty when the stored history is malformed", async () => {
    ss.set(histKey(), JSON.stringify({ lap: [{ at: "x", pct: 1 }] }));
    const { host } = await mountView(<PackPanel />, { hash: "#/", api: api(async () => withAt(0)) });
    await tick();
    assert.equal(spark(host), 0);
  });

  it("keeps working when sessionStorage throws", async () => {
    const real = window.sessionStorage;
    const boom = () => {
      throw new Error("denied");
    };
    Object.assign(window, { sessionStorage: { getItem: boom, setItem: boom, removeItem: boom } });
    try {
      const now = Date.now();
      let at = now - 30_000;
      const a = api(async () => withAt(at));
      await mountView(<PackPanel />, { hash: "#/", api: a });
      await tick();
      at = now;
      unmountView();
      const v = await mountView(<PackPanel />, { hash: "#/", api: a });
      await tick();
      assert.equal(spark(v.host), 2);
    } finally {
      Object.assign(window, { sessionStorage: real });
    }
  });

  it("gives two mounted panels the same points from one poll result", async () => {
    const pts = recent().slice(1);
    ss.set(histKey(), JSON.stringify({ lap: pts.slice(0, 1) }));
    const a = api(async () => withAt(Date.now()));
    const { host } = await mountView(
      <>
        <PackPanel />
        <PackPanel />
      </>,
      { hash: "#/", api: a },
    );
    await tick();
    assert.equal(spark(host), 2);
    assert.equal(JSON.parse(ss.get(histKey())!).lap.length, 2);
  });
});

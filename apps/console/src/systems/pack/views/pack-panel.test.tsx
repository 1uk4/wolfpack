/** Seam: the sidebar Pack panel, mounted on a fake presence answer (rows, heat, fold and its persistence, error + Retry). */
import { button, fakeHub, location, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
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
const ss = new Map<string, string>();
Object.assign(window, {
  sessionStorage: {
    getItem: (k: string) => ss.get(k) ?? null,
    setItem: (k: string, v: string) => void ss.set(k, v),
    removeItem: (k: string) => void ss.delete(k),
  },
});
const { PackPanel } = await import("./pack-panel.tsx");
import { typeSupported } from "../../../shared/events/capabilities.ts";
const { resetOldHub } = await import("../service.ts");
const { resetHistoryForTests } = await import("../../../shared/pack/load-history.ts");

beforeEach(() => {
  resetHistoryForTests();
});

beforeEach(() => mem.set("wolfpack:sidebar-pack-open", "1"));
afterEach(() => {
  mock.timers.reset();
  resetOldHub();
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

  it("opens when localStorage refuses writes (private mode)", async () => {
    mem.clear();
    const ls = window.localStorage;
    Object.assign(window, {
      localStorage: {
        getItem: () => null,
        setItem: () => {
          throw new Error("denied");
        },
        removeItem: () => undefined,
      },
    });
    try {
      const { host } = await mountView(<PackPanel />, { hash: "#/", api: api(async () => presence) });
      await tick();
      await act(async () => {
        button(host, /Pack/)!.click();
        await tick();
      });
      assert.equal(q(host, '[data-testid="pack-machine"]').length, 2);
      Object.assign(window, { localStorage: ls });
      await act(async () => {
        button(host, /Pack/)!.click(); // a write that works drops the in-memory fallback
        await tick();
      });
    } finally {
      Object.assign(window, { localStorage: ls });
    }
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
      { at: now - 6 * 60_000, cpuPct: 90, memPct: 90 },
      { at: now - 60_000, cpuPct: 40, memPct: 40 },
      { at: now - 30_000, cpuPct: 50, memPct: 50 },
    ];
  };

  it("restores the load line from sessionStorage after a reload, and drops points older than 5 minutes", async () => {
    const pts = recent();
    ss.set(histKey(), JSON.stringify({ lap: pts, vps: pts.slice(0, 2) }));
    const { host } = await mountView(<PackPanel />, { hash: "#/", api: api(async () => withAt(1)) });
    await tick();
    assert.equal(spark(host), 1);
  });

  it("starts empty when the stored history is malformed", async () => {
    ss.set(histKey(), JSON.stringify({ lap: [{ at: "x", cpuPct: 1, memPct: 1 }] }));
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

  it("sends no watch PUT while folded, and a DELETE when an open Pack is folded", async () => {
    mem.set("wolfpack:sidebar-pack-open", "0");
    const calls: string[] = [];
    const { host } = await mountView(<PackPanel />, { hash: "#/", api: watchApi(calls) });
    await tick();
    assert.deepEqual(calls, []);
    await act(async () => {
      button(host, /Pack/)!.click();
      await tick();
    });
    assert.equal(calls.length, 1);
    assert.match(calls[0]!, /^PUT /);
    await act(async () => {
      button(host, /Pack/)!.click();
      await tick();
    });
    assert.match(calls.at(-1)!, /^DELETE /);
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

describe("Pack panel live-load watch: rollback and pause", () => {
  const api = (calls: string[], failFrom = 99) => ({
    presence: {
      get: async () => presence,
      watch: async (_a: unknown, o: { watchId: string }) => {
        calls.push(`PUT ${o.watchId}`);
        if (calls.filter((c) => c.startsWith("PUT")).length > failFrom) throw new V1ClientError("not_found", "x", undefined, undefined, 404);
      },
      unwatch: async (_a: unknown, o: { watchId: string }) => void calls.push(`DELETE ${o.watchId}`),
    },
  });

  it("a hub rolled back after support was known (404 on a renew) drops presence.load support", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    const calls: string[] = [];
    await mountView(<PackPanel />, { hash: "#/", api: api(calls, 1) });
    await tick();
    assert.equal(typeSupported("presence.load"), true);
    await act(async () => mock.timers.tick(20_000));
    assert.equal(typeSupported("presence.load"), false);
    await act(async () => mock.timers.tick(40_000));
    unmountView();
    assert.equal(calls.length, 2, "no further PUT or DELETE after the rollback");
  });

  it("sends a DELETE when the tab is hidden and a PUT again when it is visible", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    const calls: string[] = [];
    await mountView(<PackPanel />, { hash: "#/", api: api(calls) });
    await tick();
    const setVis = (v: string) => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => v });
      document.dispatchEvent(new Event("visibilitychange"));
    };
    try {
      await act(async () => setVis("hidden"));
      await tick();
      assert.match(calls.at(-1)!, /^DELETE /);
      await act(async () => setVis("visible"));
      await tick();
      assert.deepEqual(
        calls.map((c) => c.split(" ")[0]),
        ["PUT", "DELETE", "PUT"],
      );
    } finally {
      setVis("visible");
      unmountView();
    }
  });
});

describe("Pack panel live load points", () => {
  it("appends a presence.load point under the row whose machine name matches, and drops an unknown machine", async () => {
    const hub = fakeHub();
    const { host } = await mountView(<PackPanel />, {
      hash: "#/",
      hub,
      api: { presence: { get: async () => presence, watch: async () => {}, unwatch: async () => {} } },
    });
    await tick();
    const sparks = () => q(host, '[data-testid="pack-spark"]').length;
    assert.equal(sparks(), 0);
    const at = Date.now();
    const ev = (machine: string, t: number) =>
      act(async () => hub.emit("pack.load", "presence.load", { id: "e1", at: new Date(t).toISOString(), data: { machine, at: t, load: load(50, 60, 10) } }));
    await ev("nobody", at);
    await ev("laptop", at + 1000);
    await ev("laptop", at + 2000);
    assert.equal(sparks(), 1);
  });

  const liveHub = async (pollAt: number) => {
    const hub = fakeHub();
    const polled = { ...presence, machines: presence.machines.map((m) => ({ ...m, at: pollAt })) };
    const { host } = await mountView(<PackPanel />, {
      hash: "#/",
      hub,
      api: { presence: { get: async () => polled, watch: async () => {}, unwatch: async () => {} } },
    });
    await tick();
    const emit = (t: number) =>
      act(async () =>
        hub.emit("pack.load", "presence.load", { id: "e2", at: new Date(t).toISOString(), data: { machine: "laptop", at: t, load: load(50, 60, 10) } }),
      );
    const meters = () => q(q(host, '[data-testid="pack-machine"]')[0]!, '[role="meter"]').map((e) => e.getAttribute("aria-label"));
    return { emit, meters };
  };

  it("rings show the newest live value when it is newer than the poll", async () => {
    const { emit, meters } = await liveHub(1000);
    await emit(2000);
    assert.deepEqual(meters().slice(0, 2), ["laptop CPU 50%", "laptop RAM 60%"]);
  });

  it("rings fall back to the poll values when no live point is newer", async () => {
    const { emit, meters } = await liveHub(5000);
    await emit(2000);
    assert.deepEqual(meters().slice(0, 2), ["laptop CPU 35%", "laptop RAM 72%"]);
  });

  it("restoring an old {at, pct} history from sessionStorage gives an empty history", async () => {
    ss.set(`wolfpack:pack-load-history:${location.origin}`, JSON.stringify({ lap: [{ at: Date.now(), pct: 40 }] }));
    const { host } = await mountView(<PackPanel />, { hash: "#/", api: api(async () => presence) });
    await tick();
    assert.equal(q(host, '[data-testid="pack-spark"]').length, 0);
  });
});

describe("Pack panel load history", () => {
  const historyApi = (watch: () => Promise<void>, loadHistory: () => Promise<unknown>) => ({
    presence: { get: async () => presence, watch, unwatch: async () => {}, loadHistory },
  });
  const recent = () => {
    const now = Date.now();
    return {
      now,
      machines: [
        {
          id: "lap",
          points: [
            { at: now - 2000, cpuPct: 20 },
            { at: now - 1000, cpuPct: 30 },
          ],
        },
      ],
    };
  };

  it("reads the history after the first watch that succeeds, a renewal included, and draws it", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    let puts = 0;
    let reads = 0;
    const watch = async () => {
      if (++puts === 1) throw new Error("unreachable");
    };
    const { host } = await mountView(<PackPanel />, { hash: "#/", api: historyApi(watch, async () => (reads++, recent())) });
    await tick();
    assert.equal(reads, 0);
    await act(async () => mock.timers.tick(20_000));
    await tick();
    await act(async () => mock.timers.tick(20_000));
    await tick();
    assert.equal(reads, 1);
    assert.equal(q(host, '[data-testid="pack-spark"]').length, 1);
  });

  it("shows no error when an old hub answers the history read with 404", async () => {
    const gone = async () => {
      throw new V1ClientError("not_found", "no such route", undefined, undefined, 404);
    };
    const { host } = await mountView(<PackPanel />, { hash: "#/", api: historyApi(async () => {}, gone) });
    await tick();
    assert.equal(q(host, '[data-testid="pack-machine"]').length, 2);
    assert.doesNotMatch(text(host), /no such route|Retry/);
  });
});

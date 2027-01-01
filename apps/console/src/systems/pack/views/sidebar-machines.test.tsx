import { fakeHub, location, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { V1ClientError } from "@wolfpack/client/browser";
import { act, useState } from "react";

const storage = () => {
  const mem = new Map<string, string>();
  return {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
    clear: () => mem.clear(),
  };
};
const session = storage();
Object.assign(window, { localStorage: storage(), sessionStorage: session });
const { MachinesSource, MachineMeters, WolfSlot } = await import("./sidebar-machines.tsx");
const { useMachineHistory } = await import("../hooks.ts");
const { typeSupported } = await import("../../../shared/events/capabilities.ts");
const { resetOldHub } = await import("../service.ts");
const { resetHistoryForTests, recordLive } = await import("../../../shared/pack/load-history.ts");

beforeEach(() => resetHistoryForTests());
afterEach(() => {
  mock.timers.reset();
  unmountView();
  resetOldHub();
  session.clear();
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
const machine = (id: string, name: string, link: string, l: ReturnType<typeof load> | undefined, extra: object[] = []) => ({
  id,
  machine: name,
  link,
  at: 1000,
  ageS: 0,
  versions: {},
  entries: [{ machine: name, kind: "workerd", id, ...(l ? { load: l } : {}) }, ...extra],
});
const presence = (second = "online") => ({
  machines: [
    machine("m2", "zulu", "online", load(35, 72, 91), [
      { machine: "zulu", kind: "wolfd", id: "scout", parent: "m2", rssMb: 1600, tokens24h: { input: 1000, output: 234, usd: 0.5 } },
    ]),
    machine("m1", "alpha", second, load(10, 20, 40)),
  ],
  wolves: [
    { machine: "m2", name: "scout", state: "online", threads: [] },
    { machine: "m1", name: "otter", state: "online", threads: [] },
  ],
  consoles: [],
  hub: { machine: "hub", entry: { machine: "hub", kind: "hubd", id: "hubd" } },
});
const api = (over: object = {}, p: () => unknown = () => presence()) => ({
  presence: { get: async () => p(), watch: async () => {}, unwatch: async () => {}, ...over },
  updates: { get: async () => ({ channel: "stable", checkedAt: null, outdated: false, components: [] }) },
});
const rings = (host: Element) =>
  [...host.querySelectorAll('[role="img"], button')].map((e) => e.getAttribute("aria-label")).filter((l) => l && /\d+%|unknown/.test(l) && !/last 3/.test(l));
const graphs = (host: Element) => [...host.querySelectorAll('[aria-label$="last 3 minutes"]')].map((e) => e.getAttribute("aria-label"));
const press = (host: Element, name: RegExp) =>
  act(async () => {
    ([...host.querySelectorAll("button")].find((b) => name.test(b.getAttribute("aria-label") ?? "")) as HTMLButtonElement).click();
  });
const view = (ids = ["m2"], watch = true) => (
  <>
    <MachinesSource watch={watch} onChange={() => {}} />
    {ids.map((id) => (
      <MachineMeters key={id} id={id} />
    ))}
  </>
);
const recent = () => {
  const now = Date.now();
  return { now, machines: [{ id: "m2", points: [2000, 1000].map((ago) => ({ at: now - ago, cpuPct: 44, memPct: 55 })) }] };
};

describe("sidebar machine list", () => {
  it("reports the machines by name, and only when the list changes", async () => {
    const seen: unknown[] = [];
    let second = "online";
    const hub = fakeHub();
    await mountView(<MachinesSource watch={false} onChange={(m) => seen.push(m)} />, { hash: "#/", hub, api: api({}, () => presence(second)) });
    await tick();
    const row = (id: string, name: string, wolf: string, online = true) => ({ id, name, online, updating: false, wolves: [wolf] });
    assert.deepEqual(seen, [null, [row("m1", "alpha", "otter"), row("m2", "zulu", "scout")]]);
    const reread = async () => {
      await act(async () => hub.emit("pack.machines", "presence.changed", {}));
      await tick();
    };
    await reread();
    assert.equal(seen.length, 2);
    second = "offline";
    await reread();
    assert.deepEqual(seen.at(-1), [row("m2", "zulu", "scout"), row("m1", "alpha", "otter", false)]);
    assert.equal(seen.length, 3);
  });

  it("holds the live watch only when asked to", async () => {
    let puts = 0;
    const watch = async () => void puts++;
    await mountView(view([], false), { hash: "#/", api: api({ watch }) });
    await tick();
    assert.equal(puts, 0);
    unmountView();
    await mountView(view([], true), { hash: "#/", api: api({ watch }) });
    await tick();
    assert.equal(puts, 1);
  });
});

describe("sidebar machine meters", () => {
  it("switches the graph to memory from its ring and back from the CPU ring", async () => {
    const { host } = await mountView(view(), { hash: "#/", api: api({ loadHistory: async () => recent() }) });
    await tick();
    assert.deepEqual(graphs(host), ["zulu CPU, last 3 minutes"]);
    await press(host, /Memory/);
    assert.deepEqual(graphs(host), ["zulu Memory, last 3 minutes"]);
    await press(host, /CPU/);
    assert.deepEqual(graphs(host), ["zulu CPU, last 3 minutes"]);
  });

  it("shows a newer live reading in the ring", async () => {
    const hub = fakeHub();
    const { host } = await mountView(view(), { hash: "#/", hub, api: api() });
    await tick();
    assert.deepEqual(rings(host).slice(0, 2), ["zulu CPU 35%", "zulu Memory 72%"]);
    const at = Date.now();
    await act(async () => hub.emit("pack.load", "presence.load", { data: { machine: "zulu", at, load: load(50, 60, 10) } }));
    assert.deepEqual(rings(host).slice(0, 2), ["zulu CPU 50%", "zulu Memory 60%"]);
  });

  it("keeps the memory ring on the newest reading that has a memory value", async () => {
    const hub = fakeHub();
    const { host } = await mountView(view(), { hash: "#/", hub, api: api() });
    await tick();
    const at = Date.now();
    const { memPct: _, ...noMem } = load(52, 0, 10);
    await act(async () => hub.emit("pack.load", "presence.load", { data: { machine: "zulu", at: at - 1000, load: load(50, 60, 10) } }));
    await act(async () => hub.emit("pack.load", "presence.load", { data: { machine: "zulu", at, load: noMem } }));
    assert.deepEqual(rings(host).slice(0, 2), ["zulu CPU 52%", "zulu Memory 60%"]);
  });

  it("shows the poll's memory value when it is newer than the last reading that has one", async () => {
    const hub = fakeHub();
    const at = Date.now();
    let polledAt = 1000;
    const p = () => ({ ...presence(), machines: presence().machines.map((m) => ({ ...m, at: polledAt })) });
    const { host } = await mountView(view(), { hash: "#/", hub, api: api({}, p) });
    await tick();
    const emit = (t: number, l: object) => act(async () => hub.emit("pack.load", "presence.load", { data: { machine: "zulu", at: t, load: l } }));
    await emit(at - 1000, load(50, 60, 10));
    polledAt = at - 500;
    await act(async () => hub.emit("pack.machines", "presence.changed", {}));
    await tick();
    const { memPct: _, ...noMem } = load(52, 0, 10);
    await emit(at, noMem);
    assert.deepEqual(rings(host).slice(0, 2), ["zulu CPU 52%", "zulu Memory 72%"]);
  });

  it("says update failed on an offline machine's row", async () => {
    const failed = {
      name: "workerd",
      machine: "m1",
      channel: "stable",
      current: "0.1.0",
      available: "0.2.0",
      notesUrl: null,
      state: "failed",
      online: false,
      commands: [],
    };
    const updates = { get: async () => ({ channel: "stable", checkedAt: null, outdated: true, components: [failed] }) };
    const { host } = await mountView(view(["m1"]), { hash: "#/", api: { ...api({}, () => presence("offline")), updates } });
    await tick();
    assert.equal(text(host), "update failed");
  });

  it("draws a graph from the sample data", async () => {
    window.localStorage.setItem("wolfpack:pack-sample", "1");
    const { host } = await mountView(view(["a"], false), { hash: "#/", api: api() });
    await tick();
    assert.deepEqual(graphs(host), ["laptop CPU, last 3 minutes"]);
    window.localStorage.removeItem("wolfpack:pack-sample");
  });

  it("shows a disk ring only for a filling disk", async () => {
    const { host } = await mountView(view(["m2", "m1"]), { hash: "#/", api: api() });
    await tick();
    assert.deepEqual(
      rings(host).filter((l) => /disk/i.test(l!)),
      ["zulu Disk 91%"],
    );
  });

  it("shows no old number for an offline machine", async () => {
    recordLive("m1", { at: Date.now(), cpuPct: 77, memPct: 66 });
    const { host } = await mountView(view(["m1"]), { hash: "#/", api: api({}, () => presence("offline")) });
    await tick();
    assert.equal(text(host), "");
    assert.deepEqual(rings(host), []);
  });

  it("draws the graph from the hub's history after a reload", async () => {
    const { host } = await mountView(view(), { hash: "#/", api: api({ loadHistory: async () => recent() }) });
    await tick();
    assert.deepEqual(graphs(host), ["zulu CPU, last 3 minutes"]);
    assert.deepEqual(rings(host).slice(0, 1), ["zulu CPU 44%"]);
  });

  it("keeps the rings and shows no graph or error on an old hub", async () => {
    const gone = async () => {
      throw new V1ClientError("not_found", "no such route", undefined, undefined, 404);
    };
    const { host } = await mountView(view(), { hash: "#/", api: api({ watch: gone, loadHistory: gone }) });
    await tick();
    assert.deepEqual(rings(host).slice(0, 2), ["zulu CPU 35%", "zulu Memory 72%"]);
    assert.deepEqual(graphs(host), []);
    assert.doesNotMatch(text(host), /no such route|Retry/);
  });

  it("is not rerendered by another machine's reading", async () => {
    let renders = 0;
    function Probe() {
      useMachineHistory("m1");
      renders++;
      return null;
    }
    await mountView(<Probe />, { hash: "#/", api: api() });
    const before = renders;
    await act(async () => recordLive("m2", { at: Date.now(), cpuPct: 1 }));
    assert.equal(renders, before);
    await act(async () => recordLive("m1", { at: Date.now(), cpuPct: 1 }));
    assert.equal(renders, before + 1);
  });
});

describe("sidebar wolf figures", () => {
  it("shows a wolf's memory and tokens, with the exact figures on hover", async () => {
    const { host } = await mountView(<WolfSlot wolf="scout" show="meta" />, { hash: "#/", api: api() });
    await tick();
    assert.equal(text(host), "1.6G · 1.2k");
    assert.equal(host.querySelector("[title]")!.getAttribute("title"), "scout: 1.6G memory, 10% of zulu · 1,234 tokens in the last 24 h ($0.50)");
  });

  it("rings a wolf with its machine's CPU, says unknown without a report, and nothing offline", async () => {
    const ring = async (wolf: string, p: () => unknown) => {
      const { host } = await mountView(<WolfSlot wolf={wolf} show="ring" />, { hash: "#/", api: api({}, p) });
      await tick();
      const found = rings(host);
      unmountView();
      return found;
    };
    assert.deepEqual(await ring("scout", () => presence()), ["online, zulu CPU 35%"]);
    const silent = { ...presence(), machines: [machine("m1", "alpha", "online", undefined)] };
    assert.deepEqual(await ring("otter", () => silent), ["online, CPU unknown"]);
    assert.deepEqual(await ring("otter", () => presence("offline")), []);
  });
});

describe("sidebar live-load watch", () => {
  const watchApi = (calls: string[], fail?: number) => ({
    presence: {
      get: async () => presence(),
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
    await mountView(view(), { hash: "#/", api: watchApi(calls) });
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
    await mountView(view(), { hash: "#/", api: watchApi([]) });
    await tick();
    assert.equal(typeSupported("presence.load"), true);
  });

  it("stops asking after an old hub answers 404", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    const calls: string[] = [];
    await mountView(view(), { hash: "#/", api: watchApi(calls, 404) });
    await tick();
    await act(async () => mock.timers.tick(60_000));
    unmountView();
    assert.deepEqual(calls.length, 1, "one PUT, and no DELETE after the 404");
    assert.equal(typeSupported("presence.load"), false);
  });
});

describe("sidebar live-load watch: rollback and pause", () => {
  const rolledApi = (calls: string[], failFrom = 99) => ({
    presence: {
      get: async () => presence(),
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
    await mountView(view(), { hash: "#/", api: rolledApi(calls, 1) });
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
    await mountView(view(), { hash: "#/", api: rolledApi(calls) });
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

describe("sidebar machine list mounted twice", () => {
  it("runs one poll timer and one watch until the last one unmounts", async () => {
    // The 30 s poll timers are held here and fired by hand; every other timer stays real.
    const pending = new Map<object, () => void>();
    const real = { set: globalThis.setTimeout, clear: globalThis.clearTimeout };
    mock.method(globalThis, "setTimeout", (fn: () => void, ms?: number) => {
      if (ms !== 30_000) return real.set(fn, ms);
      const handle = {};
      pending.set(handle, fn);
      return handle;
    });
    mock.method(globalThis, "clearTimeout", (h: never) => void (pending.delete(h) || real.clear(h)));
    mock.timers.enable({ apis: ["setInterval"] });
    let gets = 0;
    const calls: string[] = [];
    let show!: (n: number[]) => void;
    function Both() {
      const [list, set] = useState([1, 2]);
      show = set;
      return list.map((k) => <MachinesSource key={k} watch onChange={() => {}} />);
    }
    const a = api({ watch: async () => void calls.push("PUT"), unwatch: async () => void calls.push("DELETE") }, () => (gets++, presence()));
    const polls = async () => {
      const before = gets;
      const due = [...pending.values()];
      pending.clear();
      await act(async () => due.forEach((fn) => fn()));
      await tick();
      return [due.length, gets - before];
    };
    try {
      await mountView(<Both />, { hash: "#/", api: a });
      await tick();
      assert.deepEqual(calls, ["PUT"]);
      assert.deepEqual(await polls(), [1, 1]);
      await act(async () => show([2]));
      await act(async () => mock.timers.tick(20_000));
      assert.deepEqual(calls, ["PUT", "PUT"]);
      assert.deepEqual(await polls(), [1, 1]);
      await act(async () => show([]));
      assert.deepEqual(calls, ["PUT", "PUT", "DELETE"]);
      assert.deepEqual(await polls(), [0, 0]);
    } finally {
      unmountView();
      mock.restoreAll();
    }
  });
});

describe("sidebar machine history read", () => {
  const historyApi = (watch: () => Promise<void>, loadHistory: () => Promise<unknown>) => api({ watch, loadHistory });
  it("reads the history after the first watch that succeeds, a renewal included, and draws it", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    let puts = 0;
    let reads = 0;
    const watch = async () => {
      if (++puts === 1) throw new Error("unreachable");
    };
    const { host } = await mountView(view(), { hash: "#/", api: historyApi(watch, async () => (reads++, recent())) });
    await tick();
    assert.equal(reads, 0);
    await act(async () => mock.timers.tick(20_000));
    await tick();
    await act(async () => mock.timers.tick(20_000));
    await tick();
    assert.equal(reads, 1);
    assert.equal(graphs(host).length, 1);
  });

});

describe("sidebar live load points", () => {
  it("draws live points under the row whose machine name matches, and drops an unknown machine", async () => {
    const hub = fakeHub();
    const { host } = await mountView(view(), { hash: "#/", hub, api: api() });
    const at = Date.now();
    const ev = (name: string, t: number) => act(async () => hub.emit("pack.load", "presence.load", { data: { machine: name, at: t, load: load(50, 60, 10) } }));
    await ev("nobody", at);
    await ev("zulu", at - 1000);
    assert.deepEqual(graphs(host), []);
    await ev("zulu", at);
    assert.deepEqual(graphs(host), ["zulu CPU, last 3 minutes"]);
  });

  it("keeps the poll values in the rings when no live point is newer", async () => {
    const hub = fakeHub();
    const polled = { ...presence(), machines: presence().machines.map((m) => ({ ...m, at: 5000 })) };
    const { host } = await mountView(view(), { hash: "#/", hub, api: api({}, () => polled) });
    await act(async () => hub.emit("pack.load", "presence.load", { data: { machine: "zulu", at: 2000, load: load(50, 60, 10) } }));
    assert.deepEqual(rings(host).slice(0, 2), ["zulu CPU 35%", "zulu Memory 72%"]);
  });

  it("shows no meters for an online machine that reports no load", async () => {
    const silent = { ...presence(), machines: [machine("m2", "zulu", "online", undefined)] };
    const { host } = await mountView(view(), { hash: "#/", api: api({}, () => silent) });
    assert.equal(text(host), "");
    assert.deepEqual(rings(host), []);
  });
});

/** Presence: one TTL store fed by link `report` frames and console PUTs, served by GET /v1/presence, /v1/machines and /v1/wolves (work-wolfpack-DIN2Jsr). */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { LINK_PROTOCOL_VERSION, PresenceResponseSchema, parseLinkFrame, type LinkFrame, type PackFile } from "@wolfpack/protocol";
import { createHubServer, type HubServer } from "../../server.js";
import { writePack } from "../../ports/pack-file.js";
import { mintOperatorToken, mintWorkerToken, bearer, seedTokens } from "../../testing/tokens.js";

let dir = "";
let hub: HubServer;
let clock = 1_000_000;
const open: WebSocket[] = [];
const aborts: AbortController[] = [];

const pack = (): PackFile => ({
  version: 1,
  revision: 0,
  pack: { id: "demo", name: "demo", owner: "owner" },
  devices: [],
  machines: { acme: { roles: ["worker"], channel: "stable" } },
  keys: {},
  plugins: {},
  channels: {},
  wolves: { alpha: { machine: "acme", status: "active", budget: { mode: "none" }, plugins: [] } },
});

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "hubd-presence-"));
  clock = 1_000_000;
  process.env.WOLFPACK_MACHINE = "Hub-Box";
  await writePack(dir, pack(), { expectRevision: 0 });
  seedTokens(dir, ["acme"]);
  hub = await createHubServer({
    dataDir: dir,
    port: 0,
    authPollMs: 30,
    now: () => clock,
    presenceSweepMs: 20,
    linkTimers: { heartbeatMs: 100, deadAfterMs: 5000, helloTimeoutMs: 400, asleepOfflineMs: 600 },
  });
});
afterEach(async () => {
  delete process.env.WOLFPACK_MACHINE;
  for (const a of aborts.splice(0)) a.abort();
  for (const w of open.splice(0)) w.terminate();
  await hub.close();
  rmSync(dir, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => unknown | Promise<unknown>, what: string) {
  const end = Date.now() + 4000;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(15);
  }
}
async function worker(hostId: string, machine: string | undefined, hello: Record<string, unknown> = {}) {
  const ws = new WebSocket(hub.url.replace("http", "ws") + "/v1/link", { headers: bearer(mintWorkerToken(dir, hostId)) });
  open.push(ws);
  const frames: LinkFrame[] = [];
  ws.on("message", (d) => {
    const p = parseLinkFrame(d.toString());
    if (p.ok) frames.push(p.frame);
  });
  await new Promise<void>((res, rej) => (ws.once("open", () => res()), ws.once("error", rej)));
  ws.send(
    JSON.stringify({
      t: "hello",
      v: LINK_PROTOCOL_VERSION,
      hostId,
      laptop: false,
      wolves: hostId === "acme" ? [{ name: "alpha", domains: [] }] : [],
      kbRevisions: {},
      ...(machine ? { machine } : {}),
      ...hello,
    }),
  );
  await until(() => frames.find((f) => f.t === "welcome"), "welcome");
  return { ws, frames, report: (entries: unknown[], wolves?: unknown[]) => ws.send(JSON.stringify({ t: "report", entries, ...(wolves ? { wolves } : {}) })) };
}
const operator = () => ({ ...bearer(mintOperatorToken(dir)), "Content-Type": "application/json" });
const presence = async (headers: Record<string, string> = operator()) =>
  (await (await fetch(hub.url + "/v1/presence", { headers })).json()) as { machines: any[]; wolves: any[]; consoles: any[]; hub: any };
const put = (headers: Record<string, string>, id: string, body: unknown, raw?: string) =>
  fetch(hub.url + `/v1/presence/consoles/${id}`, { method: "PUT", headers, body: raw ?? JSON.stringify(body) });
const consoleBody = (over: Record<string, unknown> = {}) => ({ machine: "mac", version: "0.1.19", channel: "main", ...over });
const get = async (path: string) => (await (await fetch(hub.url + path, { headers: operator() })).json()) as Record<string, any>;
const wolfEntry = (state: "online" | "offline", threads: unknown[] = []) => ({ name: "alpha", state, threads });
const workerdEntry = { machine: "acme", kind: "workerd", id: "acme", version: "0.1.5", channel: "main" };
/** Collect the hub's SSE stream as text, so a test can wait for a `presence.changed` frame. */
async function events() {
  const ac = new AbortController();
  aborts.push(ac);
  const r = await fetch(hub.url + "/v1/events", { headers: operator(), signal: ac.signal });
  let text = "";
  void (async () => {
    const reader = r.body!.getReader();
    const dec = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        text += dec.decode(value);
      }
    } catch {
      /* aborted */
    }
  })();
  const of = (type: string) => text.match(new RegExp(`"type":"${type.replace(".", "\\.")}"[^\\n]*`, "g")) ?? [];
  return Object.assign(() => of("presence.changed"), { of });
}

describe("hubd presence", () => {
  it("a wolf is online only while its machine link is up and its report says online; a hung wolfd shows offline", async () => {
    const w = await worker("acme", "acme");
    expect(w.frames.find((f) => f.t === "welcome")).toMatchObject({ inventory: true, presence: true });
    w.report([workerdEntry], [wolfEntry("online", [{ id: "t1", focus: { workspace: "demo", itemId: "w1", since: 5 } }])]);
    await until(async () => (await presence()).wolves.some((x) => x.name === "alpha"), "wolf listed");
    expect((await presence()).wolves).toEqual([
      { machine: "acme", name: "alpha", state: "online", threads: [{ id: "t1", focus: { workspace: "demo", itemId: "w1", since: 5 } }] },
    ]);
    expect((await get("/v1/wolves/alpha")).wolf.state).toBe("online");
    expect((await get("/v1/machines/acme")).machine.link).toBe("online");

    w.report([workerdEntry], [wolfEntry("offline")]); // the workerd's probe of the wolfd timed out
    await until(async () => (await get("/v1/wolves/alpha")).wolf.state === "offline", "hung wolfd offline");
    expect((await presence()).wolves[0].threads).toEqual([{ id: "t1", focus: { workspace: "demo", itemId: "w1", since: 5 } }]); // an offline wolf keeps its last focus
    expect((await get("/v1/machines/acme")).machine.link).toBe("online");
  });

  it("a worker token sees a thread's step but not the bound work item of a workspace its host does not subscribe to", async () => {
    const w = await worker("acme", "acme");
    w.report([workerdEntry], [wolfEntry("online", [{ id: "t1", step: "running", task: "work-secret-Abc1234" }])]);
    await until(async () => (await presence()).wolves.some((x) => x.name === "alpha"), "wolf listed");
    expect((await presence()).wolves[0].threads).toEqual([{ id: "t1", step: "running", task: "work-secret-Abc1234" }]); // the owner sees it
    const seen = await presence(bearer(mintWorkerToken(dir, "acme")));
    expect(seen.wolves[0].threads).toEqual([{ id: "t1", step: "running" }]);
  });

  it("a worker token learns which wolves an update waits for, not their thread titles", async () => {
    const w = await worker("acme", "acme");
    const waitingOn = [{ wolf: "wolfa", what: "build-check", subagent: true }];
    const updateState = {
      target: "pack",
      host: "acme",
      state: "installing",
      current: "0.1.5",
      latest: "0.1.6",
      progress: null,
      lastCheck: null,
      channel: "main",
      auto: "off",
      waitingOn,
    };
    w.report([{ ...workerdEntry, updateState }], []);
    const listed = async (h?: Parameters<typeof presence>[0]) => (await presence(h)).machines[0]?.entries[0]?.updateState?.waitingOn;
    await until(async () => (await listed()) !== undefined, "update state listed");
    expect(await listed()).toEqual(waitingOn);
    expect(await listed(bearer(mintWorkerToken(dir, "acme")))).toEqual([{ wolf: "wolfa" }]);
  });

  it("closing the link takes the machine and its wolves offline at once, and keeps the last focus", async () => {
    const w = await worker("acme", "acme");
    w.report([workerdEntry], [wolfEntry("online", [{ id: "t1", focus: { workspace: "demo", itemId: "w1", since: 5 } }])]);
    await until(async () => (await get("/v1/wolves/alpha")).wolf.state === "online", "online");
    w.ws.close();
    await until(async () => (await get("/v1/machines/acme")).machine.link === "offline", "machine offline");
    expect((await get("/v1/wolves/alpha")).wolf.state).toBe("offline");
    const p = await presence();
    expect(p.machines[0]).toMatchObject({ id: "acme", link: "offline" });
    expect(p.wolves).toEqual([
      { machine: "acme", name: "alpha", state: "offline", threads: [{ id: "t1", focus: { workspace: "demo", itemId: "w1", since: 5 } }] },
    ]);
  });

  it("a machine that stops reporting goes offline when its TTL passes and a presence.changed event is emitted, without any read", async () => {
    const w = await worker("acme", "acme");
    w.report([workerdEntry], [wolfEntry("online")]);
    await until(async () => (await get("/v1/wolves/alpha")).wolf.state === "online", "online");
    const seen = await events();
    clock += 91_000;
    await until(() => seen().length > 0, "presence.changed on expiry"); // only the sweep timer ran: nothing read the store
    expect(seen()[0]).toContain(`"subject":"acme"`);
    expect((await get("/v1/machines/acme")).machine.link).toBe("offline");
    expect((await get("/v1/wolves/alpha")).wolf.state).toBe("offline");
  });

  it("a report without wolves[] (an older workerd) counts the machine's pack wolves online by the link alone", async () => {
    const w = await worker("acme", "acme");
    w.report([workerdEntry]);
    await until(async () => (await presence()).machines.length === 1, "reported");
    expect((await get("/v1/wolves/alpha")).wolf.state).toBe("online");
    expect((await presence()).wolves).toEqual([]);
  });

  it("a machine that never connected shows its wolves offline", async () => {
    expect((await get("/v1/wolves/alpha")).wolf.state).toBe("offline");
    expect((await get("/v1/machines/acme")).machine.link).toBe("offline");
  });

  it("a worker's report is listed under the host's hello machine; only its own console's version facts are kept; disconnect keeps the row offline", async () => {
    const w = await worker("my-hub-wolves", "MY-HUB");
    w.report([
      { machine: "liar", kind: "workerd", id: "my-hub-wolves", version: "0.1.5", channel: "main" },
      { machine: "liar", kind: "wolfd", id: "alpha", parent: "my-hub-wolves", version: "0.1.15", responseMs: 3 },
      { machine: "liar", kind: "hubd", id: "evil", version: "9.9.9" },
      { machine: "x", kind: "console", id: "console", version: "0.1.20", channel: "stable", uptimeS: 5, lagMs: 2, busy: true, parent: "evil" },
      { machine: "x", kind: "console", id: "second", version: "6.6.6" },
    ]);
    await until(async () => (await presence()).machines.length === 1, "report listed");
    const p = await presence();
    expect(p.hub.machine).toBe("hub-box");
    expect(p.machines[0]).toMatchObject({
      id: "my-hub-wolves",
      machine: "my-hub",
      link: "online",
      ageS: 0,
      versions: { workerd: "0.1.5", "wolfd/alpha": "0.1.15", console: "0.1.20" },
    });
    expect(p.machines[0].entries).toEqual([
      { machine: "my-hub", kind: "workerd", id: "my-hub-wolves", version: "0.1.5", channel: "main" },
      { machine: "my-hub", kind: "wolfd", id: "alpha", parent: "my-hub-wolves", version: "0.1.15", responseMs: 3 },
      { machine: "my-hub", kind: "console", id: "console", version: "0.1.20", channel: "stable", uptimeS: 5, lagMs: 2 },
    ]);
    w.ws.close();
    await until(async () => (await presence()).machines[0]?.link === "offline", "offline on disconnect");
  });

  it("GET /v1/presence serves the latest machine load and each wolf's memory, CPU and last-24 h tokens as reported; the next report replaces them", async () => {
    const w = await worker("acme", "acme");
    const load = (cpuPct: number) => ({ cores: 8, cpuPct, memPct: 50, memUsedMb: 8_000, memTotalMb: 16_000, diskPct: 40, diskUsedGb: 200, diskTotalGb: 500 });
    w.report(
      [
        { ...workerdEntry, load: load(12) },
        { machine: "acme", kind: "wolfd", id: "alpha", parent: "acme", rssMb: 420, cpuPct: 3.5, tokens24h: { input: 1200, output: 300, usd: 0.42 } },
      ],
      [wolfEntry("online")],
    );
    await until(async () => (await presence()).machines[0]?.entries.length === 2, "report listed");
    const entries = (await presence()).machines[0].entries;
    expect(entries[0].load).toEqual(load(12));
    expect(entries[1]).toMatchObject({ kind: "wolfd", id: "alpha", rssMb: 420, cpuPct: 3.5, tokens24h: { input: 1200, output: 300, usd: 0.42 } });
    expect(PresenceResponseSchema.safeParse(await presence()).success).toBe(true);

    w.report(
      [
        { ...workerdEntry, load: load(97) },
        { machine: "acme", kind: "wolfd", id: "alpha", parent: "acme", rssMb: 500, cpuPct: 80 },
      ],
      [wolfEntry("online")],
    );
    await until(async () => (await presence()).machines[0].entries[0].load?.cpuPct === 97, "latest load");
    expect((await presence()).machines[0].entries[1]).toMatchObject({ rssMb: 500, cpuPct: 80 });
  });

  it("a report with an out-of-range load is refused, and the last good one stays", async () => {
    const w = await worker("acme", "acme");
    w.report([{ ...workerdEntry, load: { cores: 4, cpuPct: 10, memPct: 10, memUsedMb: 1, memTotalMb: 10 } }], [wolfEntry("online")]);
    await until(async () => (await presence()).machines[0]?.entries[0]?.load, "first load");
    w.report([{ ...workerdEntry, load: { cores: 4, cpuPct: 140, memPct: 10, memUsedMb: 1, memTotalMb: 10 } }], [wolfEntry("online")]);
    await sleep(100);
    expect((await presence()).machines[0].entries[0].load.cpuPct).toBe(10);
  });

  it("a host whose hello had no machine contributes no services, even if its entries name one", async () => {
    const w = await worker("old-box", undefined);
    w.report([{ machine: "liar", kind: "workerd", id: "old-box", version: "0.1.0" }]);
    await sleep(150);
    expect((await presence()).machines.flatMap((m) => m.entries)).toEqual([]);
  });

  it("a replaced link's close does not take the newer link's machine offline", async () => {
    const first = await worker("acme", "acme");
    const second = await worker("acme", "acme");
    second.report([workerdEntry], [wolfEntry("online")]);
    await until(async () => (await get("/v1/wolves/alpha")).wolf.state === "online", "online");
    first.ws.terminate();
    await sleep(200);
    expect((await get("/v1/wolves/alpha")).wolf.state).toBe("online");
  });

  it("a console PUT is bound to its token; a machine's own console report wins over a heartbeat; rows expire after the console TTL", async () => {
    const a = operator();
    expect((await put(a, "console", consoleBody({ version: "0.1.19" }))).status).toBe(200);
    expect((await put(a, "console", consoleBody({ version: "0.1.20" }))).status).toBe(200);
    expect((await put(operator(), "console", consoleBody({ version: "6.6.6" }))).status).toBe(403);
    expect((await presence()).consoles).toEqual([
      {
        machine: "mac",
        id: "console",
        ageS: 0,
        versions: { console: "0.1.20" },
        entry: { machine: "mac", kind: "console", id: "console", version: "0.1.20", channel: "main" },
      },
    ]);
    const w = await worker("mac-howler", "mac");
    w.report([{ machine: "mac", kind: "console", id: "console", version: "0.1.21" }]);
    await until(async () => (await presence()).machines.length === 1, "reported");
    expect((await presence()).consoles).toEqual([]);
    w.ws.close();
    expect((await put(a, "other", consoleBody({ machine: "pc" }))).status).toBe(200);
    clock += 46_000;
    expect((await presence()).consoles).toEqual([]);
  });

  it("console PUT refuses bad bodies, an invalid machine, an oversized body, a worker token and no token; a full store answers busy", async () => {
    const a = operator();
    expect((await put(a, "console", consoleBody({ version: "x".repeat(5000) }))).status).toBe(400);
    expect((await put(a, "console", undefined, "{nope")).status).toBe(400);
    expect((await put(a, "console", consoleBody({ machine: "Not A Machine!" }))).status).toBe(400);
    expect((await put(a, "console", undefined, JSON.stringify(consoleBody()) + " ".repeat(5000))).status).toBe(400);
    expect((await put({ "Content-Type": "application/json" }, "console", consoleBody())).status).toBe(401);
    expect((await put({ ...bearer(mintWorkerToken(dir, "w1")), "Content-Type": "application/json" }, "console", consoleBody())).status).toBe(403);
    for (let i = 0; i < 64; i++) expect((await put(a, `c${i}`, consoleBody())).status).toBe(200);
    expect((await put(a, "c64", consoleBody())).status).toBe(409);
    expect((await presence()).consoles).toHaveLength(64);
  });

  it("a linked host that never reports is kept for 8 days; an unlinked one is dropped after 7", async () => {
    const w = await worker("acme", "acme");
    clock += 8 * 86_400_000;
    await sleep(100); // several sweeps
    expect((await get("/v1/machines/acme")).machine.link).toBe("online");
    expect((await presence()).machines.map((m) => m.id)).toEqual(["acme"]);
    w.ws.close();
    await until(async () => (await get("/v1/machines/acme")).machine.link === "offline", "offline");
    expect((await presence()).machines.map((m) => m.id)).toEqual(["acme"]);
    clock += 7 * 86_400_000 + 1000;
    await until(async () => (await presence()).machines.length === 0, "dropped after 7 days unlinked");
  });

  it("a host whose hello machine is laptop and hostId acme shows /v1/machines/acme online", async () => {
    const w = await worker("acme", "laptop");
    w.report([workerdEntry], [wolfEntry("online")]);
    await until(async () => (await get("/v1/wolves/alpha")).wolf.state === "online", "online");
    expect((await get("/v1/machines/acme")).machine.link).toBe("online");
  });

  it("console PUT refuses an id outside [A-Za-z0-9._-]{1,64}", async () => {
    const a = operator();
    expect((await put(a, "bad%20id", consoleBody())).status).toBe(400);
    expect((await put(a, "x".repeat(65), consoleBody())).status).toBe(400);
    expect((await put(a, "ok.id_1-a", consoleBody())).status).toBe(200);
  });

  it("GET /v1/pack/health grades each link from the presence store: ok, slow is degraded, offline is down; the pack is its worst", async () => {
    const health = async () => (await (await fetch(hub.url + "/v1/pack/health", { headers: operator() })).json()) as any;
    const w = await worker("acme", "acme");
    w.report([workerdEntry], [wolfEntry("online")]);
    await until(async () => (await health()).machines[0]?.status === "ok", "machine ok");
    let h = await health();
    expect(h).toMatchObject({
      status: "ok",
      hub: { status: "ok" },
      machines: [{ id: "acme", status: "ok" }],
      wolves: [{ name: "alpha", machine: "acme", status: "ok" }],
    });
    w.report([{ ...workerdEntry, lagMs: 900 }], [wolfEntry("online")]);
    await until(async () => (await health()).machines[0]?.status === "degraded", "machine degraded");
    h = await health();
    expect(h.status).toBe("degraded");
    expect(h.machines[0]).toMatchObject({ status: "degraded", reason: "slow" });
    w.ws.close();
    await until(async () => (await health()).machines[0]?.status === "down", "machine down");
    h = await health();
    expect(h).toMatchObject({
      status: "down",
      machines: [{ status: "down", reason: "offline" }],
      wolves: [{ name: "alpha", status: "down", reason: "machine_offline" }],
    });
    expect((await fetch(hub.url + "/v1/pack/health")).status).toBe(401);
  });

  it("GET /v1/pack/health: a worker-scope token reads it, no thread task leaks, an offline wolf on an up machine is down, and lag 250 ms is the degraded boundary", async () => {
    const asWorker = { ...bearer(mintWorkerToken(dir, "acme")) };
    const health = async () => (await (await fetch(hub.url + "/v1/pack/health", { headers: asWorker })).json()) as any;
    const w = await worker("acme", "acme");
    w.report([{ ...workerdEntry, lagMs: 249 }], [wolfEntry("online", [{ id: "t1", task: "work-demo-secret1", step: "running" }])]);
    await until(async () => (await health()).machines[0]?.status === "ok", "machine ok at 249 ms");
    const res = await fetch(hub.url + "/v1/pack/health", { headers: asWorker });
    expect(res.status).toBe(200);
    expect(JSON.stringify(await res.json())).not.toContain("task");
    w.report([{ ...workerdEntry, lagMs: 250 }], [wolfEntry("offline")]);
    await until(async () => (await health()).machines[0]?.status === "degraded", "machine degraded at 250 ms");
    const h = await health();
    expect(h.machines[0]).toMatchObject({ status: "degraded", reason: "slow" });
    expect(h.wolves[0]).toMatchObject({ name: "alpha", status: "down", reason: "offline" });
  });

  it("GET /v1/presence needs a token (any paired scope may read it); /healthz carries no presence; the inventory routes are gone", async () => {
    expect((await fetch(hub.url + "/v1/presence")).status).toBe(401);
    expect((await fetch(hub.url + "/v1/presence", { headers: bearer(mintWorkerToken(dir, "w1")) })).status).toBe(200); // pack-wide read for machine scope too
    expect(await (await fetch(hub.url + "/healthz")).text()).not.toContain("consoles");
    expect((await fetch(hub.url + "/v1/inventory", { headers: operator() })).status).toBe(404);
    expect((await fetch(hub.url + "/v1/inventory/report", { method: "POST", headers: operator(), body: "{}" })).status).toBe(404);
  });

  describe("live load", () => {
    const L = (cpuPct: number) => ({ cores: 8, cpuPct, memPct: 50, memUsedMb: 8_000, memTotalMb: 16_000, diskPct: 40, diskUsedGb: 200, diskTotalGb: 500 });
    const watchOf = (frames: LinkFrame[]) => frames.filter((f) => f.t === "watch").map((f) => (f as { on: boolean }).on);
    const lease = (method: "PUT" | "DELETE") => fetch(hub.url + "/v1/presence/watch", { method, headers: operator() });

    it("a lease turns watch on for capable workers only, renews it, and expiry turns it off", async () => {
      const cap = await worker("acme", "acme", { liveLoad: true });
      const old = await worker("old", "old");
      expect((await lease("PUT")).status).toBe(204);
      await until(() => watchOf(cap.frames).length === 1, "watch on");
      expect(watchOf(cap.frames)).toEqual([true]);
      clock += 61_000; // past the 60 s ttl
      await until(() => watchOf(cap.frames).includes(false), "watch off");
      expect(old.frames.some((f) => f.t === "watch")).toBe(false);
    });

    it("a load frame shows in GET /v1/presence and emits one throttled presence.load, never presence.changed", async () => {
      const w = await worker("acme", "acme", { liveLoad: true });
      w.report([workerdEntry], [wolfEntry("online")]);
      await until(async () => (await presence()).machines[0]?.entries.length === 1, "report");
      expect((await lease("PUT")).status).toBe(204); // load frames are only taken while someone watches
      const ev = await events();
      await sleep(100);
      const changedBefore = ev().length;
      w.ws.send(JSON.stringify({ t: "load", load: L(11) }));
      await until(async () => (await presence()).machines[0].entries[0].load?.cpuPct === 11, "load shown");
      w.ws.send(JSON.stringify({ t: "load", load: L(12) })); // same clock second: no second event
      await until(async () => (await presence()).machines[0].entries[0].load?.cpuPct === 12, "second load shown");
      await until(() => ev.of("presence.load").length === 1, "presence.load");
      clock += 1_000;
      w.ws.send(JSON.stringify({ t: "load", load: L(13) }));
      await until(() => ev.of("presence.load").length === 2, "second presence.load");
      expect(ev.of("presence.load")[1]).toContain('"cpuPct":13');
      expect(ev().length).toBe(changedBefore);
    });

    it("a worker's history reaches a viewer on the hub's clock, and live frames continue it despite jitter", async () => {
      const w = await worker("acme", "acme", { liveLoad: true, loadHistory: true });
      w.report([workerdEntry], [wolfEntry("online")]);
      await until(async () => (await presence()).machines[0]?.entries.length === 1, "report");
      const auth = operator();
      const read = async () => (await (await fetch(hub.url + "/v1/presence/load-history", { headers: auth })).json()) as any;
      const tab = (method: "PUT" | "DELETE") => fetch(hub.url + "/v1/presence/watch", { method, headers: auth });
      expect((await tab("PUT")).status).toBe(204);
      await until(() => watchOf(w.frames).length === 1, "watch on");
      const first = read();
      await sleep(50);
      w.ws.send(
        JSON.stringify({
          t: "load.history",
          now: 5_000_000,
          points: [
            { at: 4_000_000, cpuPct: 99 },
            { at: 4_998_000, cpuPct: 1 },
          ],
        }),
      );
      expect(await first).toEqual({ now: clock, machines: [{ id: "acme", points: [{ at: clock - 2000, cpuPct: 1 }] }] });
      const ev = await events();
      w.ws.send(JSON.stringify({ t: "load", load: L(2) }));
      await until(() => ev.of("presence.load").length === 1, "first live");
      clock += 900;
      w.ws.send(JSON.stringify({ t: "load", load: L(3) }));
      await until(() => ev.of("presence.load").length === 2, "early live");
      expect((await read()).machines[0].points.map((p: { cpuPct: number }) => p.cpuPct)).toEqual([1, 2, 3]);
      expect((await tab("DELETE")).status).toBe(204);
      expect((await read()).machines).toEqual([]);
    });

    const historyViewer = () => {
      const auth = operator();
      return {
        watch: () => fetch(hub.url + "/v1/presence/watch", { method: "PUT", headers: auth }),
        read: async () => {
          const from = Date.now();
          const body = (await (await fetch(hub.url + "/v1/presence/load-history", { headers: auth })).json()) as any;
          return { machines: body.machines, ms: Date.now() - from };
        },
      };
    };

    it("a history read does not wait for an old worker, and waits only once for one that never delivers", async () => {
      const viewer = historyViewer();
      const old = await worker("acme", "acme", { liveLoad: true });
      await viewer.watch();
      await until(() => watchOf(old.frames).length === 1, "watch on");
      expect((await viewer.read()).ms).toBeLessThan(1000);
      const silent = await worker("acme", "acme", { liveLoad: true, loadHistory: true });
      await until(() => watchOf(silent.frames).length === 1, "watch on");
      expect((await viewer.read()).ms).toBeGreaterThanOrEqual(1400);
      expect((await viewer.read()).ms).toBeLessThan(1000);
    });

    it("a replaced link closing late does not stop the read waiting for the new link's history", async () => {
      const viewer = historyViewer();
      const first = await worker("acme", "acme", { liveLoad: true, loadHistory: true });
      await viewer.watch();
      await until(() => watchOf(first.frames).length === 1, "watch on");
      const closed = new Promise((r) => first.ws.once("close", r));
      const next = await worker("acme", "acme", { liveLoad: true, loadHistory: true });
      await closed;
      await sleep(50);
      const reading = viewer.read();
      await sleep(50);
      next.ws.send(JSON.stringify({ t: "load.history", now: 9000, points: [{ at: 9000, cpuPct: 5 }] }));
      expect((await reading).machines).toEqual([{ id: "acme", points: [{ at: clock, cpuPct: 5 }] }]);
    });

    it("refuses a load.history frame that is oversized or out of range", async () => {
      const viewer = historyViewer();
      const w = await worker("acme", "acme", { liveLoad: true, loadHistory: true });
      await viewer.watch();
      await until(() => watchOf(w.frames).length === 1, "watch on");
      const send = (points: unknown[]) => w.ws.send(JSON.stringify({ t: "load.history", now: 9000, points }));
      send(Array.from({ length: 181 }, () => ({ at: 9000, cpuPct: 5 })));
      send([{ at: 9000, cpuPct: 101 }]);
      await until(() => w.frames.filter((f) => f.t === "error" && f.code === "bad_frame").length === 2, "both refused");
      expect((await viewer.read()).machines).toEqual([]);
    });

    it("leases are per watch id: dropping one tab's lease keeps watch on until the last one goes", async () => {
      const w = await worker("acme", "acme", { liveLoad: true });
      const auth = operator(); // operator() mints a new token per call; the lease is keyed by token id, so reuse one
      const tab = (method: "PUT" | "DELETE", id: string) => fetch(hub.url + "/v1/presence/watch", { method, headers: { ...auth, "x-wolfpack-watch-id": id } });
      await tab("PUT", "tab-a");
      await tab("PUT", "tab-b");
      await until(() => watchOf(w.frames).length === 1, "watch on");
      expect((await tab("DELETE", "tab-a")).status).toBe(204);
      await sleep(150);
      expect(watchOf(w.frames)).toEqual([true]);
      expect((await tab("DELETE", "tab-b")).status).toBe(204);
      await until(() => watchOf(w.frames).includes(false), "watch off");
    });

    it("a worker that connects while watched is told watch on", async () => {
      expect((await lease("PUT")).status).toBe(204);
      const w = await worker("acme", "acme", { liveLoad: true });
      await until(() => watchOf(w.frames).length === 1, "watch on at connect");
      expect(watchOf(w.frames)).toEqual([true]);
    });
  });
});

/** Pack, machine, presence and wolf events on /v1/events (work-wolfpack-06043Ct): payloads, one pack.revision per write, presence transitions, scope rows. */
import { EventEmitter } from "node:events";
import type { ServerResponse } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { LINK_PROTOCOL_VERSION, V1EventSchema, parseLinkFrame, type LinkFrame, type PackFile } from "@wolfpack/protocol";
import { createEventBus } from "./events.js";
import { writePack } from "../../ports/pack-file.js";
import { createHubServer, type HubServer } from "../../server.js";
import { createTokenStore } from "../auth/auth.js";
import { bearer, mintOperatorToken, mintWorkerToken, seedTokens } from "../../testing/tokens.js";

let dir = "";
let hub: HubServer;
let clock = 1_000_000;
const sockets: WebSocket[] = [];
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
  dir = mkdtempSync(join(tmpdir(), "hubd-events-pack-"));
  clock = 1_000_000;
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
  for (const a of aborts.splice(0)) a.abort();
  for (const w of sockets.splice(0)) w.terminate();
  await hub.close();
  rmSync(dir, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => unknown, what: string) {
  const end = Date.now() + 4000;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(15);
  }
}
const owner = () => ({ ...bearer(mintOperatorToken(dir)), "Content-Type": "application/json" });

/** Collect the parsed data frames of GET /v1/events. */
function stream(headers: Record<string, string>, query = "", extra: Record<string, string> = {}) {
  const ac = new AbortController();
  aborts.push(ac);
  const frames: any[] = [];
  const closed: { reason?: string } = {};
  void (async () => {
    const r = await fetch(hub.url + "/v1/events" + query, { headers: { ...headers, ...extra }, signal: ac.signal });
    const reader = r.body!.getReader();
    const dec = new TextDecoder();
    let buf = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return void (closed.reason = "server ended the stream");
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const d = /^data: (.*)$/m.exec(buf.slice(0, i));
          buf = buf.slice(i + 2);
          if (d) frames.push(JSON.parse(d[1]!));
        }
      }
    } catch {
      closed.reason = ac.signal.aborted ? "aborted by test" : "read error";
    }
  })();
  return { frames, closed, types: () => frames.map((f) => f.type) };
}

async function worker(hostId: string) {
  const ws = new WebSocket(hub.url.replace("http", "ws") + "/v1/link", { headers: bearer(mintWorkerToken(dir, hostId)) });
  sockets.push(ws);
  const got: LinkFrame[] = [];
  ws.on("message", (d) => {
    const p = parseLinkFrame(d.toString());
    if (p.ok) got.push(p.frame);
  });
  await new Promise<void>((res, rej) => (ws.once("open", () => res()), ws.once("error", rej)));
  ws.send(
    JSON.stringify({ t: "hello", v: LINK_PROTOCOL_VERSION, hostId, laptop: false, wolves: [{ name: "alpha", domains: [] }], kbRevisions: {}, machine: hostId }),
  );
  await until(() => got.find((f) => f.t === "welcome"), "welcome");
  const entry = { machine: hostId, kind: "workerd", id: hostId, version: "0.1.5", channel: "main" };
  return {
    report: () =>
      ws.send(
        JSON.stringify({
          t: "report",
          entries: [entry],
          wolves: [{ name: "alpha", state: "online", threads: [{ id: "t1", focus: { workspace: "demo", itemId: "w1", since: 5 } }] }],
        }),
      ),
  };
}

describe("pack, machine, presence and wolf events", () => {
  it("emits exactly one pack.revision per pack write that changed something, none for a no-op, and every frame parses with the v1 schema", async () => {
    const s = stream(owner());
    await sleep(100);
    const got = await fetch(hub.url + "/v1/pack", { headers: owner() });
    const etag = got.headers.get("etag")!;
    const before = ((await got.json()) as { revision: number }).revision; // startup writes (the signing publish) already moved it
    const patch = (p: unknown) =>
      fetch(hub.url + "/v1/pack", { method: "PATCH", headers: { ...owner(), "If-Match": etag }, body: JSON.stringify({ patch: p }) });
    expect((await patch({ pack: { name: "one" } })).status).toBe(200);
    expect((await patch({ pack: { name: "two" } })).status).toBe(412); // stale If-Match: refused, nothing written
    await until(() => s.types().includes("pack.revision"), "pack.revision");
    await sleep(150);
    const revs = s.frames.filter((f) => f.type === "pack.revision");
    expect(revs).toHaveLength(1);
    expect(revs[0].data).toEqual({ revision: before + 1, previous: before });
    expect(revs[0].workspace).toBeUndefined();
    expect(revs[0].actor.kind).toBe("owner");
    for (const f of s.frames) expect(V1EventSchema.safeParse(f).success).toBe(true);
  });

  it("a machine that stops reporting yields machine.offline and wolf.state-changed on TTL expiry, then presence.changed for the machine", async () => {
    const s = stream(owner());
    await sleep(100);
    const w = await worker("acme");
    w.report();
    await until(() => s.types().includes("wolf.state-changed"), "online");
    // No report may be in flight here: a report that reaches the hub after the jump is a fresh report and keeps the machine online.
    clock += 91_000; // only the sweep timer notices
    const r = s;
    await until(
      () => r.types().includes("machine.offline") && r.types().includes("wolf.state-changed"),
      `offline events (stream closed: ${r.closed.reason ?? "no, still open"}; got ${JSON.stringify(r.types())})`,
    );
    await until(() => r.types().includes("presence.changed"), "presence.changed");
    const off = r.frames.find((f) => f.type === "machine.offline");
    expect(off.data).toEqual({ machineId: "acme", lastSeenAt: new Date(1_000_000).toISOString() });
    expect(r.frames.find((f) => f.type === "wolf.state-changed" && f.data.state === "offline").data).toEqual({
      wolf: "alpha",
      machineId: "acme",
      state: "offline",
    });
    expect(r.frames.find((f) => f.type === "presence.changed" && f.data.kind === "machine" && !f.data.online).data).toEqual({
      subject: "acme",
      kind: "machine",
      online: false,
      focus: null,
    });
    expect(r.types().filter((t) => t === "machine.offline")).toHaveLength(1);
    for (const f of r.frames) expect(V1EventSchema.safeParse(f).success).toBe(true);
  });

  it("an owner stream sees machine.online, wolf.state-changed and presence.changed for a wolf coming up; a worker stream (wolf scope) sees them too; ?types= narrows", async () => {
    const ownerS = stream(owner());
    const workerS = stream(bearer(mintWorkerToken(dir, "acme")));
    const onlyMachine = stream(owner(), "?types=machine.*");
    await sleep(100);
    const w = await worker("acme");
    w.report();
    await until(() => ownerS.types().includes("wolf.state-changed"), "wolf online");
    await sleep(100);
    const kinds = ownerS.frames
      .filter((f) => f.type === "presence.changed")
      .map((f) => f.data.kind)
      .sort();
    expect(kinds).toEqual(["machine", "wolf"]);
    expect(ownerS.frames.find((f) => f.type === "wolf.state-changed").data).toEqual({ wolf: "alpha", machineId: "acme", state: "online" });
    expect(ownerS.frames.find((f) => f.type === "presence.changed" && f.data.kind === "wolf").data.focus).toEqual({ workspace: "demo", itemId: "w1" });
    expect(workerS.types()).toContain("machine.online");
    expect(new Set(onlyMachine.types())).toEqual(new Set(["machine.online"]));
  });

  it("an explicit machine:<id> token sees machine.* and wolf.state-changed but not presence.changed; a legacy host worker token keeps the wolf scope and sees presence.changed", async () => {
    const s = createTokenStore(dir);
    const machineTok = s.redeem(s.mintPairingCode({ scope: "machine:acme" }).code, "machine-acme").token;
    const machineS = stream(bearer(machineTok));
    const legacyS = stream(bearer(mintWorkerToken(dir, "acme")));
    await sleep(100);
    const w = await worker("acme");
    w.report();
    await until(() => legacyS.types().includes("wolf.state-changed") && machineS.types().includes("wolf.state-changed"), "wolf online");
    await sleep(100);
    expect(new Set(machineS.types())).toEqual(new Set(["machine.online", "wolf.state-changed"]));
    expect(legacyS.types()).toContain("presence.changed");
  });
});

const fakeRes = () => {
  const res = new EventEmitter() as EventEmitter & { written: string[]; destroyed: boolean; writableEnded: boolean; writableLength: number };
  res.written = [];
  res.destroyed = false;
  res.writableEnded = false;
  res.writableLength = 0;
  Object.assign(res, { writeHead: () => res, write: (s: string) => (res.written.push(s), true), end: () => {}, destroy: () => {} });
  return res as unknown as ServerResponse & { written: string[] };
};
const typesOf = (res: { written: string[] }) =>
  res.written.flatMap((w) => (/^data: (.*)$/m.exec(w) ? [JSON.parse(/^data: (.*)$/m.exec(w)![1]!).type as string] : []));

describe("scope rows on the bus", () => {
  afterEach(() => vi.restoreAllMocks());
  const actor = { kind: "system", id: "hub" } as const;
  const emitAll = (bus: ReturnType<typeof createEventBus>) => {
    bus.emitV1("pack.revision", { revision: 2, previous: 1 }, actor);
    bus.emitV1("machine.online", { machineId: "acme" }, actor);
    bus.emitV1("machine.offline", { machineId: "acme", lastSeenAt: null }, actor);
    bus.emitV1("wolf.state-changed", { wolf: "alpha", machineId: "acme", state: "online" }, actor);
    bus.emitV1("presence.changed", { subject: "acme", kind: "machine", online: true, focus: null }, actor);
  };
  const all = ["pack.revision", "machine.online", "machine.offline", "wolf.state-changed", "presence.changed"];

  it("owner sees all five; a workspace-bound wolf sees them all (pack-wide); a machine token sees all but presence.changed", () => {
    const bus = createEventBus();
    const o = fakeRes();
    const wolf = fakeRes();
    const m = fakeRes();
    bus.attach(o, undefined, undefined, { filter: {}, scope: { kind: "owner" } });
    bus.attach(wolf, undefined, undefined, { filter: { workspace: "demo" }, scope: { kind: "wolf", workspaces: ["demo"] } });
    bus.attach(m, undefined, undefined, { filter: {}, scope: { kind: "machine" } });
    emitAll(bus);
    expect(typesOf(o)).toEqual(all);
    expect(typesOf(wolf)).toEqual(all);
    expect(typesOf(m)).toEqual(["pack.revision", "machine.online", "machine.offline", "wolf.state-changed"]);
  });

  it("presence.load reaches live streams but takes no sequence and no replay slot", () => {
    const bus = createEventBus();
    const live = fakeRes();
    bus.attach(live, undefined, undefined, { filter: {}, scope: { kind: "owner" } });
    bus.emitV1("pack.revision", { revision: 2, previous: 1 }, actor);
    const load = { cores: 2, cpuPct: 5, memPct: 5, memUsedMb: 1, memTotalMb: 2 };
    for (let i = 0; i < 5; i++) bus.emitV1("presence.load", { machine: "acme", load, at: i }, actor);
    bus.emitV1("pack.revision", { revision: 3, previous: 2 }, actor);
    expect(typesOf(live)).toEqual(["pack.revision", "presence.load", "presence.load", "presence.load", "presence.load", "presence.load", "pack.revision"]);
    const ids = live.written.filter((w) => w.startsWith("id: ")).map((w) => /^id: (.*)$/m.exec(w)![1]!.split(":")[1]);
    expect(ids).toEqual(["1", "2"]); // consecutive: the load events took no sequence
    const late = fakeRes();
    bus.attach(late, `${/^id: (.*):/m.exec(live.written.find((w) => w.startsWith("id: "))!)![1]}:0`, undefined, { filter: {}, scope: { kind: "owner" } });
    expect(typesOf(late)).toEqual(["pack.revision", "pack.revision"]); // replay has no load events
  });

  it("drops an event whose data fails the schema without throwing", () => {
    const bus = createEventBus();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const o = fakeRes();
    bus.attach(o, undefined, undefined, { filter: {}, scope: { kind: "owner" } });
    expect(() => bus.emitV1("pack.revision", { revision: "x" }, actor)).not.toThrow();
    expect(typesOf(o)).toEqual([]);
  });
});

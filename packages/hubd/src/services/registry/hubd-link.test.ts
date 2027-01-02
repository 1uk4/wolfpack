/** Worker link contract: upgrade auth, hello/welcome, registration rules, presence, replace, revoke, bad frames. */
import { request } from "node:http";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { LINK_PROTOCOL_VERSION, findV1Route, parseLinkFrame, type LinkFrame, type LinkPresence } from "@wolfpack/protocol";
import { createTokenStore } from "../auth/auth.js";
import { packFile } from "../../ports/layout.js";
import { createHubServer, type HubServer } from "../../server.js";
import { OP as OP_AUTH, seedTokens } from "../../testing/tokens.js";
import { packSeeder } from "../../testing/pack-seed.js";

const OP = { ...OP_AUTH, "Content-Type": "application/json" };
let dir = "";
let hub: HubServer;
let hubClosed = false;
let store: ReturnType<typeof createTokenStore>;
const open: WebSocket[] = [];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "hubd-link-"));
  hubClosed = false;
  process.env.WOLFPACK_MACHINE = "Hub-Box";
  seedTokens(dir);
  hub = await createHubServer({
    dataDir: dir,
    port: 0,
    authPollMs: 30,
    linkTimers: { heartbeatMs: 100, deadAfterMs: 1000, helloTimeoutMs: 400, asleepOfflineMs: 600 },
  });
  store = createTokenStore(dir);
});
afterEach(async () => {
  delete process.env.WOLFPACK_MACHINE;
  for (const w of open.splice(0)) w.terminate();
  try {
    chmodSync(dirname(packFile(dir)), 0o755);
  } catch {
    /* not created */
  }
  if (!hubClosed) await hub.close();
  rmSync(dir, { recursive: true, force: true });
});

async function mint(kind: "worker" | "console", hostId?: string) {
  const { code } = store.mintPairingCode({ kind, ...(hostId ? { hostId } : {}) });
  const r = store.redeem(code, "t", kind, hostId);
  return { token: r.token, tokenId: r.tokenId };
}
const wsUrl = () => hub.url.replace("http", "ws") + "/v1/link";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function eventually(cond: () => unknown | Promise<unknown>, what: string, ms = 4000) {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(15);
  }
}

class Conn {
  frames: LinkFrame[] = [];
  closed?: number;
  constructor(readonly ws: WebSocket) {
    open.push(ws);
    ws.on("message", (d) => {
      const p = parseLinkFrame(d.toString());
      if (p.ok) this.frames.push(p.frame);
    });
    ws.on("close", (c) => (this.closed = c));
  }
  send(f: unknown) {
    this.ws.send(typeof f === "string" ? f : JSON.stringify(f));
  }
  until(cond: () => unknown, what: string, ms = 4000) {
    return eventually(cond, what, ms);
  }
  frame<T extends LinkFrame["t"]>(t: T) {
    return this.frames.find((f) => f.t === t) as Extract<LinkFrame, { t: T }> | undefined;
  }
}
async function connect(token: string): Promise<Conn> {
  const ws = new WebSocket(wsUrl(), { headers: { Authorization: `Bearer ${token}` } });
  await new Promise<void>((res, rej) => (ws.once("open", () => res()), ws.once("error", rej)));
  return new Conn(ws);
}
const hello = (hostId: string, extra: Record<string, unknown> = {}) => ({
  t: "hello",
  v: LINK_PROTOCOL_VERSION,
  hostId,
  laptop: false,
  wolves: [],
  kbRevisions: {},
  ...extra,
});
async function join_(token: string, hostId: string, extra: Record<string, unknown> = {}) {
  const c = await connect(token);
  c.send(hello(hostId, extra));
  await c.until(() => c.frame("welcome"), "welcome");
  return c;
}
const seed = () => packSeeder(hub.url, OP);
/** The operator creates wolves (and any domains they need) up front. */
async function register(name: string, domains: string[] = [], host?: string) {
  await seed().must(seed().wolf(name, { domains, host }), `register ${name}`);
}
async function domain(name: string) {
  expect((await packSeeder(hub.url, OP).workspace(name)).ok).toBe(true);
}
const wolfOf = async (name: string) => (await seed().list("wolves")).find((w) => w.name === name);
const watch = () => {
  const seen: Array<[string, LinkPresence]> = [];
  hub.link.onPresence((h, p) => seen.push([h, p]));
  return seen;
};
const rejectedWith = (headers: Record<string, string>) =>
  new Promise<number>((resolve) => {
    const ws = new WebSocket(wsUrl(), { headers });
    ws.on("unexpected-response", (_q, res) => resolve(res.statusCode ?? 0));
    ws.on("error", () => {});
  });

describe("hubd worker link: workspace instances", () => {
  const inst = (workspace: string, path: string, manifestRef?: string) => ({ workspace, wolf: "alpha", path, ...(manifestRef ? { manifestRef } : {}) });
  const rows = async () => (await (await fetch(`${hub.url}/v1/registry/instances`, { headers: OP })).json()) as { instances: Record<string, unknown>[] };

  it("a workspace.instances frame writes only the link's own host rows, served with presence; a later frame replaces them", async () => {
    const a = await join_((await mint("worker", "box")).token, "box");
    const b = await join_((await mint("worker", "box2")).token, "box2");
    expect(a.frame("welcome")).toMatchObject({ instances: true });
    b.send({ t: "workspace.instances", instances: [inst("wolfpack", "/srv/wp")] });
    a.send({ t: "workspace.instances", instances: [inst("wolfpack", "/srv/x/wp", ".wolfpack/workspace.yaml@abc1234"), inst("orchard", "/srv/x/sj")] });
    await eventually(async () => (await rows()).instances.length === 3, "three rows");
    a.send({ t: "workspace.instances", instances: [inst("wolfpack", "/srv/x/wp2")] });
    await eventually(async () => (await rows()).instances.length === 2, "box replaced");
    const got = (await rows()).instances
      .map(({ seenAt, ...r }) => (expect(typeof seenAt).toBe("string"), r))
      .sort((x: any, y: any) => x.host.length - y.host.length);
    expect(got).toEqual([
      { id: "box:alpha:wolfpack", host: "box", workspace: "wolfpack", wolf: "alpha", path: "/srv/x/wp2", presence: "online" },
      { id: "box2:alpha:wolfpack", host: "box2", workspace: "wolfpack", wolf: "alpha", path: "/srv/wp", presence: "online" },
    ]);
  });

  it("keeps repos on a row, and for a duplicate (wolf, workspace) in one frame the last row wins", async () => {
    const a = await join_((await mint("worker", "box")).token, "box");
    const repos = [
      { name: "repo-a", rel: "repo-a", kind: "git" },
      { name: "docs", rel: "docs", kind: "folder" },
    ];
    a.send({ t: "workspace.instances", instances: [inst("wp", "/p"), { ...inst("wp", "/q"), repos }, inst("other", "/o")] });
    await eventually(async () => (await rows()).instances.length === 2, "two rows");
    const got = (await rows()).instances.find((r: any) => r.workspace === "wp") as any;
    expect(got.path).toBe("/q");
    expect(got.repos).toEqual(repos);
  });

  it("refuses a whole frame with an invalid or oversized row (or over 256 rows) and keeps the host's rows; a spoofed host or id in a row is ignored", async () => {
    const a = await join_((await mint("worker", "box")).token, "box");
    a.send({ t: "workspace.instances", instances: [inst("wp", "/p")] });
    await eventually(async () => (await rows()).instances.length === 1, "first row");
    const bads: unknown[][] = [
      [inst("wp", "/p\nx")], // control character in the path
      [inst("a:b", "/p")], // ':' would break the id
      [inst("wp", "/" + "x".repeat(1100))], // oversized path
      [inst("wp", "/p", "no-sha-here")], // manifestRef without @sha
      Array.from({ length: 257 }, (_, i) => inst(`w${i}`, "/p")), // over the cap
    ];
    for (const list of bads) {
      const before = a.frames.filter((f) => f.t === "error").length;
      a.send({ t: "workspace.instances", instances: list });
      await a.until(() => a.frames.filter((f) => f.t === "error").length > before, "bad_frame");
    }
    expect((await rows()).instances.map((r: any) => r.path)).toEqual(["/p"]);
    a.send({ t: "workspace.instances", instances: Array.from({ length: 256 }, (_, i) => inst(`w${i}`, "/p")) });
    await eventually(async () => (await rows()).instances.length === 256, "256 rows accepted");
    a.send({ t: "workspace.instances", instances: [{ ...inst("wp", "/p"), host: "box2", id: "evil", seenAt: "2000-01-01T00:00:00.000Z" }] });
    await eventually(async () => (await rows()).instances.length === 1, "spoof frame applied");
    const [only] = (await rows()).instances as any[];
    expect(only).toMatchObject({ id: "box:alpha:wp", host: "box" });
    expect(only.seenAt).not.toBe("2000-01-01T00:00:00.000Z");
  });

  it("marks rows of an offline host stale once they are about ten minutes old, and only those", async () => {
    const d2 = mkdtempSync(join(tmpdir(), "hubd-link-stale-"));
    seedTokens(d2);
    mkdirSync(dirname(packFile(d2)), { recursive: true });
    const old = new Date(Date.now() - 11 * 60_000).toISOString();
    const fresh = new Date(Date.now() - 60_000).toISOString();
    const mk = (host: string, seenAt: string) => ({ id: `${host}:alpha:wp`, host, workspace: "wp", wolf: "alpha", path: `/${host}`, seenAt });
    writeFileSync(join(dirname(packFile(d2)), "registry-instances.json"), JSON.stringify({ instances: [mk("gone", old), mk("recent", fresh)] }));
    const h2 = await createHubServer({ dataDir: d2, port: 0, authPollMs: 30 });
    try {
      const got = (await (await fetch(`${h2.url}/v1/registry/instances`, { headers: OP })).json()) as { instances: any[] };
      expect(got.instances.map((r) => [r.host, r.presence, r.stale])).toEqual([
        ["gone", "offline", true],
        ["recent", "offline", undefined],
      ]);
    } finally {
      await h2.close();
      rmSync(d2, { recursive: true, force: true });
    }
  });

  it("a wolf token cannot reach another wolf's workspace tree (nor its own through the console relay)", async () => {
    await register("alpha");
    await register("beta");
    const a = await join_((await mint("worker", "box")).token, "box", { wolves: [{ name: "alpha", domains: [] }] });
    await join_((await mint("worker", "box2")).token, "box2", { wolves: [{ name: "beta", domains: [] }] });
    const { code } = store.mintPairingCode({ kind: "worker", hostId: "box", scope: "wolf:alpha@box" });
    const wolfA = { Authorization: `Bearer ${store.redeem(code, "t", "worker", "box").token}` };
    expect((await fetch(`${hub.url}/v1/wolves/beta/workspace/tree?root=%2Fw`, { headers: wolfA })).status).toBe(403);
    expect((await fetch(`${hub.url}/v1/threads/beta%2Fhome/changes`, { headers: wolfA })).status).toBe(403);
    expect(a.closed).toBeUndefined();
  });

  it("a worker token sees only the instances of workspaces its host subscribes to; the owner sees all", async () => {
    await domain("wp");
    await domain("sj");
    await register("alpha", ["wp"]);
    await register("beta", ["sj"]);
    const a = await join_((await mint("worker", "box")).token, "box", { wolves: [{ name: "alpha", domains: ["wp"] }] });
    const b = await join_((await mint("worker", "box2")).token, "box2", { wolves: [{ name: "beta", domains: ["sj"] }] });
    a.send({ t: "workspace.instances", instances: [{ ...inst("wp", "/srv/a/wp"), domain: "wp" }, { ...inst("sj", "/srv/a/claimsj") }] });
    b.send({
      t: "workspace.instances",
      instances: [
        { workspace: "sj", wolf: "beta", path: "/srv/b/sj", domain: "sj" },
        { workspace: "scratch", wolf: "beta", path: "/srv/b/x", domain: "sj" },
        { workspace: "other", wolf: "beta", path: "/srv/b/o" },
      ],
    });
    await eventually(async () => (await rows()).instances.length === 5, "all rows");
    const workerToken = (await mint("worker", "box")).token;
    const seen = (await (await fetch(`${hub.url}/v1/registry/instances`, { headers: { Authorization: `Bearer ${workerToken}` } })).json()) as {
      instances: any[];
    };
    expect(seen.instances.map((r) => r.path)).toEqual(["/srv/a/wp"]);
    const other = (await (
      await fetch(`${hub.url}/v1/registry/instances`, { headers: { Authorization: `Bearer ${(await mint("worker", "box2")).token}` } })
    ).json()) as { instances: any[] };
    expect(other.instances.map((r) => r.path).sort()).toEqual(["/srv/b/sj", "/srv/b/x"]); // visible by `domain` only: a host naming a workspace "sj" without the domain ("claimsj" on box) proves nothing
  });
});

describe("hubd worker link: upgrade", () => {
  it("authenticates before upgrading: no token 401, the old shared key 401, console token 403", async () => {
    expect(await rejectedWith({})).toBe(401);
    expect(await rejectedWith({ Authorization: "Bearer nope" })).toBe(401);
    expect(await rejectedWith({ "X-API-Key": "legacy-key-0123456789" })).toBe(401);
    expect(await rejectedWith({ Authorization: `Bearer ${(await mint("console")).token}` })).toBe(403);
  });

  it("an upgrade on any other path is a 404", async () => {
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(`${hub.url}/v1/other`, {
        headers: { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==" },
      });
      req.on("response", (res) => (res.resume(), resolve(res.statusCode ?? 0)));
      req.on("upgrade", () => reject(new Error("upgraded")));
      req.on("error", reject);
      req.end();
    });
    expect(status).toBe(404);
  });
});

describe("hubd worker link: hello and registration", () => {
  it("registers the host and its pre-registered wolves; welcome carries heartbeat; presence goes online", async () => {
    await register("alpha");
    const seen = watch();
    const { token } = await mint("worker", "box");
    const c = await join_(token, "box", { wolves: [{ name: "alpha", domains: [] }] });
    expect(c.frame("welcome")).toMatchObject({ v: LINK_PROTOCOL_VERSION, heartbeatMs: 100, deadAfterMs: 1000, retired: [], rejected: [], domainMismatch: [] });
    expect((await seed().list("machines")).map((h) => h.name)).toEqual(["box"]);
    expect((await wolfOf("alpha")).host).toBe("box");
    expect(hub.link.presence("box")).toBe("online");
    expect(seen).toEqual([["box", "online"]]);
  });

  it("GET /v1/wolves returns the librarian/kbReadable the worker reported (old-shape wolves claim nothing; offline claims nothing)", async () => {
    await register("librarian");
    await register("mirror");
    await register("plain");
    const flags = async () =>
      Object.fromEntries(
        ((await (await fetch(`${hub.url}/v1/wolves`, { headers: OP })).json()) as any).wolves.map((w: any) => [w.name, [w.status, w.librarian, w.kbReadable]]),
      );
    const c = await join_((await mint("worker", "box")).token, "box", {
      wolves: [
        { name: "librarian", domains: [], librarian: true },
        { name: "mirror", domains: [], kbReadable: true },
        { name: "plain", domains: [] },
      ],
    });
    expect(await flags()).toEqual({ librarian: ["online", true, true], mirror: ["online", false, true], plain: ["online", false, false] });
    c.send({ t: "wolf.add", wolf: { name: "plain", domains: [], kbReadable: true } }); // a later wolf.add updates the flags
    await c.until(async () => (await flags()).plain[2] === true, "wolf.add flags");
    c.ws.close();
    await c.until(async () => (await flags()).librarian[0] === "offline", "offline");
    expect((await flags()).librarian).toEqual(["offline", false, false]);
  });

  it("GET /v1/wolves answers rows the protocol v1 response schema accepts: registry-only, online with flags, and pack-backed", async () => {
    await register("reg");
    await register("blu");
    await register("pk");
    const tag = (await fetch(`${hub.url}/v1/pack`, { headers: OP })).headers.get("etag")!;
    const patch = await fetch(`${hub.url}/v1/pack`, {
      method: "PATCH",
      headers: { ...OP, "If-Match": tag },
      body: JSON.stringify({
        patch: {
          machines: { box: { roles: ["worker"], channel: "stable" } },
          wolves: { pk: { machine: "box", status: "active", persona: { color: "blue" }, tiers: { fast: { model: "haiku" } }, runtime: { subagents: 2 } } },
        },
      }),
    });
    expect(patch.status, await patch.clone().text()).toBe(200);
    await join_((await mint("worker", "box")).token, "box", {
      wolves: [
        { name: "blu", domains: [], color: "blue", librarian: true, kbReadable: true },
        { name: "pk", domains: [] },
      ],
    });
    const body = await (await fetch(`${hub.url}/v1/wolves`, { headers: OP })).json();
    const parsed = findV1Route("GET", "/v1/wolves")!.response!.safeParse(body);
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    const items = (body as { items: { name: string; host: string; machine?: string; state: string }[] }).items;
    expect(items.map((w) => [w.name, w.host, w.machine, w.state])).toEqual([
      ["reg", "", undefined, "offline"],
      ["blu", "box", "box", "online"],
      ["pk", "box", "box", "online"],
    ]);
  });

  it("GET /v1/wolves carries the color the worker reported; a wolf without one has none; a later wolf.add updates it; offline drops it", async () => {
    await register("blu");
    await register("nocolor");
    const list = async () => ((await (await fetch(`${hub.url}/v1/wolves`, { headers: OP })).json()) as any).wolves;
    const colors = async () => Object.fromEntries((await list()).map((w: any) => [w.name, w.color ?? null]));
    const c = await join_((await mint("worker", "box")).token, "box", {
      wolves: [
        { name: "blu", domains: [], color: "blue" },
        { name: "nocolor", domains: [] },
      ],
    });
    expect(await colors()).toEqual({ blu: "blue", nocolor: null });
    c.send({ t: "wolf.add", wolf: { name: "blu", domains: [], color: "green" } });
    await c.until(async () => (await colors()).blu === "green", "wolf.add color");
    c.ws.close();
    await c.until(async () => (await list()).every((w: any) => w.status === "offline"), "offline");
    expect(await colors()).toEqual({ blu: null, nocolor: null });
  });

  it("a junk or over-long wolf color never fails a hello or wolf.add: the wolf registers and GET /v1/wolves omits the color", async () => {
    await register("junk");
    await register("late");
    const list = async () => ((await (await fetch(`${hub.url}/v1/wolves`, { headers: OP })).json()) as any).wolves;
    const byName = async () => Object.fromEntries((await list()).map((w: any) => [w.name, w]));
    const c = await join_((await mint("worker", "box")).token, "box", {
      wolves: [
        { name: "junk", domains: [], color: "x".repeat(40) },
        { name: "late", domains: [] },
      ],
    });
    expect(c.frames.some((f) => f.t === "error")).toBe(false);
    expect((await byName()).junk.status).toBe("online");
    expect((await byName()).junk.color).toBeUndefined();
    c.send({ t: "wolf.add", wolf: { name: "late", domains: [], color: "#ff0000" } });
    c.send({ t: "wolf.add", wolf: { name: "junk", domains: [], color: "blue" } });
    await c.until(async () => (await byName()).junk.color === "blue", "later valid wolf.add still lands");
    expect(c.frames.some((f) => f.t === "error")).toBe(false);
    expect((await byName()).late.status).toBe("online");
    expect((await byName()).late.color).toBeUndefined();
  });

  it("an unknown wolf is not created (no name squatting): rejected in welcome, and on wolf.add", async () => {
    await register("alpha");
    const c = await join_((await mint("worker", "box")).token, "box", {
      wolves: [
        { name: "alpha", domains: [] },
        { name: "squat", domains: [] },
      ],
    });
    expect(c.frame("welcome")?.rejected).toEqual(["squat"]);
    c.send({ t: "wolf.add", wolf: { name: "squat2", domains: [] } });
    await c.until(() => c.frames.some((f) => f.t === "error" && f.code === "rejected"), "wolf.add rejected");
    expect((await seed().list("wolves")).map((w) => w.name)).toEqual(["alpha"]);
  });

  it("two hosts claim one wolf: the second is refused, the wolf stays on the first (even while the first is asleep)", async () => {
    await register("alpha");
    const a = await join_((await mint("worker", "box")).token, "box", { laptop: true, wolves: [{ name: "alpha", domains: [] }] });
    a.send({ t: "sleep" });
    await a.until(() => hub.link.presence("box") === "asleep", "asleep");
    const b = await join_((await mint("worker", "evil")).token, "evil", { wolves: [{ name: "alpha", domains: [] }] });
    expect(b.frame("welcome")?.rejected).toEqual(["alpha"]);
    b.send({ t: "wolf.add", wolf: { name: "alpha", domains: [] } });
    await b.until(() => b.frames.some((f) => f.t === "error" && f.code === "rejected"), "refused");
    expect((await wolfOf("alpha")).host).toBe("box");
    // n is far above the hub's own heartbeat pings (1, 2, ...; every 100ms here), which reach every host and would match n: 1
    expect(hub.link.sendToWolf("alpha", { t: "ping", n: 987654 })).toBe(true); // routed to box, not evil
    await a.until(() => a.frames.some((f) => f.t === "ping" && f.n === 987654), "ping reached box");
    expect(b.frames.some((f) => f.t === "ping" && f.n === 987654)).toBe(false);
  });

  it("the registry owns domains: a reported domain is not granted, an empty report does not wipe them, mismatches are listed", async () => {
    await domain("wolfpack");
    await domain("acme");
    await register("alpha", ["wolfpack"]);
    await register("beta", ["wolfpack"]);
    const c = await join_((await mint("worker", "box")).token, "box", {
      wolves: [
        { name: "alpha", domains: ["wolfpack", "acme"] },
        { name: "beta", domains: [] },
      ],
    });
    const mm = c.frame("welcome")!.domainMismatch;
    expect(mm).toEqual([
      { wolf: "alpha", reported: ["acme", "wolfpack"], granted: ["wolfpack"] },
      { wolf: "beta", reported: [], granted: ["wolfpack"] },
    ]);
    expect((await wolfOf("alpha")).domains).toEqual(["wolfpack"]);
    expect((await wolfOf("beta")).domains).toEqual(["wolfpack"]);
    const roles = (await (await fetch(`${hub.url}/v1/wolves/alpha`, { headers: OP })).json()).wolf.roles;
    expect(Object.keys(roles)).toEqual(["wolfpack"]); // a reported domain never becomes a subscription
    c.send({ t: "wolf.add", wolf: { name: "alpha", domains: ["acme"] } });
    await sleep(100);
    expect((await wolfOf("alpha")).domains).toEqual(["wolfpack"]);
  });

  it("wolf.remove clears the host (entry kept); omitted wolves in a later hello are cleared, not deleted", async () => {
    await register("alpha");
    await register("gamma");
    const { token } = await mint("worker", "box");
    const c = await join_(token, "box", { wolves: [{ name: "alpha", domains: [] }] });
    c.send({ t: "wolf.add", wolf: { name: "gamma", domains: [] } });
    await eventually(async () => (await wolfOf("gamma")).host === "box", "gamma added");
    c.send({ t: "wolf.remove", name: "gamma" });
    await eventually(async () => (await wolfOf("gamma")).host === undefined, "gamma cleared");
    c.ws.terminate();
    const d = await join_(token, "box", { wolves: [] });
    await eventually(async () => (await wolfOf("alpha")).host === undefined, "alpha cleared by omission");
    expect(await wolfOf("alpha")).toBeDefined();
    d.ws.terminate();
  });

  it("a wolf that has not reported since the hub started keeps its machine when a hello omits it", async () => {
    await seed().must(seed().machine("box"), "machine");
    await register("fresh", [], "box");
    await join_((await mint("worker", "box")).token, "box", { wolves: [] });
    expect((await wolfOf("fresh")).host).toBe("box");
  });

  it("a wolf moved to another machine keeps it when that machine's hello omits it before it ever reported there", async () => {
    await seed().must(seed().machine("a"), "machine a");
    await seed().must(seed().machine("b"), "machine b");
    await register("w", [], "a");
    await join_((await mint("worker", "a")).token, "a", { wolves: [{ name: "w", domains: [] }] });
    const etag = (await fetch(`${hub.url}/v1/pack`, { headers: OP })).headers.get("etag")!;
    const body = JSON.stringify({ patch: { wolves: { w: { machine: "b" } } } });
    await seed().must(fetch(`${hub.url}/v1/pack`, { method: "PATCH", headers: { ...OP, "If-Match": etag }, body }), "move w");
    await join_((await mint("worker", "b")).token, "b", { wolves: [] });
    expect((await wolfOf("w")).host).toBe("b");
  });

  it("a retired wolf is never resurrected and is listed in welcome.retired", async () => {
    await register("alpha");
    const { token } = await mint("worker", "box");
    const c = await join_(token, "box", { wolves: [{ name: "alpha", domains: [] }] });
    c.ws.terminate();
    expect((await seed().retire("alpha")).status).toBe(200);
    const d = await join_(token, "box", { wolves: [{ name: "alpha", domains: [] }] });
    expect(d.frame("welcome")?.retired).toEqual(["alpha"]);
    expect((await wolfOf("alpha")).status).toBe("retired");
  });

  it("a failing registration leaves the existing connection untouched (no zombie replace)", async () => {
    if (process.getuid?.() === 0) return; // root ignores directory permissions
    await register("alpha");
    const { token } = await mint("worker", "box");
    const a = await join_(token, "box"); // box online, alpha unowned
    chmodSync(dirname(packFile(dir)), 0o500); // registry writes now fail
    const b = await connect(token);
    b.send(hello("box", { wolves: [{ name: "alpha", domains: [] }] })); // would change the registry
    await b.until(() => b.closed !== undefined, "b dropped");
    expect(b.frames.some((f) => f.t === "error" && f.code === "internal")).toBe(true);
    expect(b.closed).toBe(1011);
    expect(a.closed).toBeUndefined();
    expect(hub.link.presence("box")).toBe("online");
  });
});

describe("hubd worker link: handshake rules", () => {
  it("rejects a hello for another host id (4401) and a major version mismatch (4001, error frame first)", async () => {
    const { token } = await mint("worker", "box");
    const a = await connect(token);
    a.send(hello("other"));
    await a.until(() => a.closed !== undefined, "close");
    expect(a.closed).toBe(4401);
    const b = await connect(token);
    b.send(hello("box", { v: 2 }));
    await b.until(() => b.closed !== undefined, "close");
    expect(b.closed).toBe(4001);
    expect(b.frame("error")?.code).toBe("version_mismatch");
    expect(b.frame("error")?.details).toEqual({ supported: LINK_PROTOCOL_VERSION });
    expect(hub.link.presence("box")).toBe("offline");
  });

  it("a future hello shape with an incompatible version still gets 4001", async () => {
    const c = await connect((await mint("worker", "box")).token);
    c.send({ t: "hello", v: 7, hostId: "box", wolves: "a different shape now" });
    await c.until(() => c.closed !== undefined, "close");
    expect(c.closed).toBe(4001);
    expect(c.frame("error")?.code).toBe("version_mismatch");
  });

  it("a hello over the wolf cap is a bad_frame, not fatal", async () => {
    const c = await connect((await mint("worker", "box")).token);
    c.send(hello("box", { wolves: Array.from({ length: 257 }, (_, i) => ({ name: `w${i}`, domains: [] })) }));
    await c.until(() => c.frame("error"), "error");
    expect(c.frame("error")?.code).toBe("bad_frame");
    expect(c.closed).toBeUndefined();
  });

  it("a big frame before the hello closes 1009; after the hello larger frames are accepted", async () => {
    const a = await connect((await mint("worker", "box")).token);
    a.send(JSON.stringify({ t: "hello", pad: "x".repeat(100_000) }));
    await a.until(() => a.closed !== undefined, "close");
    expect(a.closed).toBe(1009);
    const b = await join_((await mint("worker", "box2")).token, "box2");
    b.send(JSON.stringify({ t: "chunk", id: "w-1", data: "x".repeat(100_000), seq: 0 })); // a valid relay frame, ignored
    b.send({ t: "ping", n: 5 });
    await b.until(() => b.frames.some((f) => f.t === "pong" && f.n === 5), "still alive after a 100KB frame");
  });

  it("no hello within the timeout closes 4400", async () => {
    const c = await connect((await mint("worker", "box")).token);
    await c.until(() => c.closed !== undefined, "close");
    expect(c.closed).toBe(4400);
  });

  it("an unknown frame gets error bad_frame and the link stays up; ping is answered", async () => {
    const c = await join_((await mint("worker", "box")).token, "box");
    c.send({ t: "nonsense" });
    c.send("not json");
    c.send({ t: "ping", n: 7 });
    await c.until(() => c.frame("pong"), "pong");
    expect(c.frames.filter((f) => f.t === "error").map((f) => (f as any).code)).toEqual(["bad_frame", "bad_frame"]);
    expect(c.closed).toBeUndefined();
  });
});

describe("hubd /healthz pack summary", () => {
  it("lists every host with its presence, pairing label and non-retired wolves, sorted, without a token", async () => {
    for (const w of ["beta", "alpha", "old", "lappy"]) await register(w);
    const pair = (hostId: string, label: string) => store.redeem(store.mintPairingCode({ kind: "worker", hostId }).code, label, "worker", hostId).token;
    const box = await join_(pair("sfo", "my-hub"), "sfo", {
      machine: "my-hub",
      commands: ["key.set", "wolves.restart", "workerd.restart", "key.remove", "logs.fetch", "update.run"],
      wolves: [
        { name: "beta", domains: [] },
        { name: "alpha", domains: [] },
        { name: "old", domains: [] },
      ],
    });
    expect((await seed().retire("old")).status).toBe(200);
    const lap = await join_(pair("mac", "Alpha MBP"), "mac", { laptop: true, wolves: [{ name: "lappy", domains: [] }] });
    lap.send({ t: "sleep" });
    await lap.until(() => hub.link.presence("mac") === "asleep", "asleep");
    expect((await packSeeder(hub.url, OP).machine("cron")).status).toBe(201);
    const gone = await join_(pair("cron", "cron-box"), "cron");
    gone.ws.close(1000);
    await gone.until(() => hub.link.presence("cron") === "offline", "offline");
    const body = (await (await fetch(hub.url + "/healthz")).json()) as {
      machine?: string;
      hosts: { id: string; label?: string; machine?: string; presence: string; since?: string; wolves: unknown[] }[];
    };
    expect(body.machine).toBe("hub-box"); // the hub's own machine (WOLFPACK_MACHINE, normalised)
    expect(body.hosts.map(({ since: _s, ...h }) => h)).toEqual([
      { id: "cron", label: "cron-box", presence: "offline", wolves: [] },
      { id: "mac", presence: "asleep", wolves: [{ name: "lappy", status: "offline" }] },
      {
        id: "sfo",
        label: "my-hub",
        machine: "my-hub",
        commands: ["wolves.restart", "workerd.restart", "logs.fetch", "update.run"],
        presence: "online",
        wolves: [
          { name: "alpha", status: "online" },
          { name: "beta", status: "online" },
        ],
      },
    ]);
    for (const h of body.hosts) expect(Number.isNaN(Date.parse(h.since ?? ""))).toBe(false); // each presence change is timestamped
    // Key kinds are advertised to the hub but never listed on the unauthenticated /healthz.
    expect(body.hosts.find((h) => h.id === "sfo")?.commands).not.toContain("key.set");
    expect(body.hosts.find((h) => h.id === "sfo")?.commands).not.toContain("key.remove");
    // A label that is not hostname-like (a space, a person's name) is never sent on the unauthenticated /healthz.
    expect(body.hosts.find((h) => h.id === "mac")).not.toHaveProperty("label");
    // A machine removed from the pack that is not linked any more leaves the list.
    expect((await seed().deleteMachine("cron")).status).toBe(200);
    await sleep(2100); // past the summary cache
    expect(((await (await fetch(hub.url + "/healthz")).json()) as typeof body).hosts.map((h) => h.id)).toEqual(["mac", "sfo"]);
    box.ws.terminate();
    await box.until(() => hub.link.presence("sfo") === "offline", "sfo offline");
    const after = (await (await fetch(hub.url + "/healthz")).json()) as typeof body;
    expect(after.hosts.find((h) => h.id === "sfo")).toMatchObject({
      presence: "offline",
      wolves: [
        { name: "alpha", status: "offline" },
        { name: "beta", status: "offline" },
      ],
    }); // a change shows at once, not after the cache
  });
});

describe("hubd worker link: machine", () => {
  it("stores the normalised machine, ignores an invalid one, and an older worker reconnecting clears the stale value", async () => {
    const token = (await mint("worker", "box")).token;
    const a = await join_(token, "box", { machine: "MY-HUB.local" });
    expect(hub.link.machine("box")).toBe("my-hub");
    a.ws.close(1000);
    await a.until(() => hub.link.presence("box") === "offline", "offline");
    const b = await join_(token, "box", { machine: "my_box" });
    expect(hub.link.machine("box")).toBeUndefined();
    b.ws.close(1000);
  });
});

describe("hubd worker link: presence", () => {
  it("the hub pings; steady traffic keeps the link alive, silence past deadAfter drops it to offline", async () => {
    const seen = watch();
    const c = await join_((await mint("worker", "box")).token, "box");
    await c.until(() => c.frame("ping"), "hub ping");
    const keep = setInterval(() => c.send({ t: "pong", n: 0 }), 100);
    await sleep(1600); // well past deadAfter (1000ms): only the traffic keeps it up
    expect(hub.link.presence("box")).toBe("online");
    clearInterval(keep);
    await c.until(() => c.closed !== undefined, "dead drop", 3000);
    expect(hub.link.presence("box")).toBe("offline");
    expect(seen.at(-1)).toEqual(["box", "offline"]);
  });

  it("a clean close is asleep for a laptop and offline otherwise; a sleep frame is asleep even after an unclean drop", async () => {
    const lap = await join_((await mint("worker", "lap")).token, "lap", { laptop: true });
    lap.send({ t: "bye" });
    lap.ws.close(1000);
    await lap.until(() => lap.closed !== undefined, "close");
    expect(hub.link.presence("lap")).toBe("asleep");
    const srv = await join_((await mint("worker", "srv")).token, "srv", { laptop: false });
    srv.ws.close(1000);
    await srv.until(() => srv.closed !== undefined, "close");
    expect(hub.link.presence("srv")).toBe("offline");
    const sl = await join_((await mint("worker", "sl")).token, "sl");
    sl.send({ t: "sleep" });
    await sl.until(() => hub.link.presence("sl") === "asleep", "asleep");
    sl.ws.terminate();
    await sl.until(() => sl.closed !== undefined, "close");
    expect(hub.link.presence("sl")).toBe("asleep");
  });

  it("ping/pong does not undo asleep; asleep turns offline after asleepOfflineMs; a new hello is online again", async () => {
    const { token } = await mint("worker", "box");
    const c = await join_(token, "box");
    c.send({ t: "sleep" });
    await c.until(() => hub.link.presence("box") === "asleep", "asleep");
    c.send({ t: "ping", n: 1 });
    c.send({ t: "pong", n: 0 });
    await c.until(() => c.frames.some((f) => f.t === "pong"), "pong");
    expect(hub.link.presence("box")).toBe("asleep");
    await eventually(() => hub.link.presence("box") === "offline", "asleep -> offline (600ms in this test)", 3000);
    c.ws.terminate();
    const d = await join_(token, "box");
    expect(hub.link.presence("box")).toBe("online");
    d.ws.terminate();
  });

  it("work frames after a sleep frame bring the host back online; an active link is not flipped offline by the asleep timer", async () => {
    await register("alpha");
    const { token } = await mint("worker", "box");
    const c = await join_(token, "box", { wolves: [{ name: "alpha", domains: [] }] });
    c.send({ t: "sleep" });
    await c.until(() => hub.link.presence("box") === "asleep", "asleep");
    c.send({ t: "wolf.add", wolf: { name: "alpha", domains: [] } });
    await c.until(() => hub.link.presence("box") === "online", "online after wolf.add");
    // Asleep again, but the link keeps sending non-ping frames: the timer (600ms) must not take it offline.
    c.send({ t: "sleep" });
    await c.until(() => hub.link.presence("box") === "asleep", "asleep again");
    const keep = setInterval(() => c.send({ t: "wolf.remove", name: "nobody" }), 100);
    await sleep(1000); // past asleepOfflineMs
    clearInterval(keep);
    expect(hub.link.presence("box")).not.toBe("offline");
    expect(c.closed).toBeUndefined();
  });

  it("a newer connection from the same host replaces the old one (4409) without flipping presence offline", async () => {
    const seen = watch();
    const { token } = await mint("worker", "box");
    const a = await join_(token, "box");
    const b = await join_(token, "box");
    await a.until(() => a.closed !== undefined, "old closed");
    expect(a.closed).toBe(4409);
    expect(a.frame("error")?.code).toBe("replaced");
    expect(hub.link.presence("box")).toBe("online");
    expect(seen).toEqual([["box", "online"]]);
    b.ws.terminate();
  });

  it("revoking the token closes the link with 4401", async () => {
    const { token, tokenId } = await mint("worker", "box");
    const c = await join_(token, "box");
    store.revoke(tokenId);
    await c.until(() => c.closed !== undefined, "revoke close");
    expect(c.closed).toBe(4401);
    await eventually(() => hub.link.presence("box") === "offline", "offline");
  });

  it("close() ends open links", async () => {
    const c = await join_((await mint("worker", "box")).token, "box");
    hubClosed = true;
    await hub.close();
    await c.until(() => c.closed !== undefined, "closed");
  });
});

describe("hubd worker link: a deleted machine stays deleted", () => {
  it("DELETE /v1/machines/:id revokes the machine's legacy host token: its link closes and it cannot hello the machine back into the pack", async () => {
    const { token } = await mint("worker", "box");
    const c = await join_(token, "box");
    expect((await seed().list("machines")).map((h) => h.name)).toEqual(["box"]);
    const pack = await fetch(`${hub.url}/v1/pack`, { headers: OP });
    const del = await fetch(`${hub.url}/v1/machines/box`, { method: "DELETE", headers: { ...OP, "If-Match": pack.headers.get("etag")! } });
    expect(del.status).toBe(200);
    await c.until(() => c.closed !== undefined, "the old link is closed");
    expect(await rejectedWith({ Authorization: `Bearer ${token}` })).toBe(401);
    expect((await seed().list("machines")).map((h) => h.name)).toEqual([]);
  });
});

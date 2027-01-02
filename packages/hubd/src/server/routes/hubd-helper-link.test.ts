import { createPublicKey } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keyFingerprint, seal } from "@wolfpack/client/runtime";
import { createLink, createService, enrol, initState, loadState, readLink, takeEnrolment, type Config } from "@wolfpack/helper";
import { helperKeySealContext } from "@wolfpack/protocol/helper";
import { loadOrCreateHelperKey } from "../../adapters/helper-key.js";
import { createHelperStore } from "../../services/helpers/helper-store.js";
import { createHubServer, type HubServer } from "../../server.js";
import { registerWolfOnHost, standardCast } from "../../testing/tokens.js";

const HASH = "sha256:0123456789abcdef";
const URL_A = "https://tools.example.com/mcp";
const WOLVES = [{ user: "alpha", wolfIds: ["w1"] }];

let dir = "";
let stateDir = "";
let hub: HubServer;
let owner: Record<string, string>;
let config: Config;
let service: ReturnType<typeof createService>;
let link: ReturnType<typeof createLink>;
let logged = "";
let fingerprint = "";
let helperKey = "";
let lost: string | undefined;
let failing: string | undefined;

const realFetch = globalThis.fetch;
const startHub = (port = 0) => createHubServer({ dataDir: dir, port });
const restartHub = async () => {
  const port = Number(new URL(hub.url).port);
  await hub.close();
  hub = await startHub(port);
};
const boot = () => {
  service = createService({
    config,
    loaded: loadState(stateDir, config.helperId),
    stateDir,
    backend: {
      tool: async () => undefined,
      list: async () => ({ tools: [{ name: "read", hash: HASH, definition: { description: "reads" } }], omitted: 0 }),
    },
    log: () => {},
    reload: () => config,
  });
  link = createLink({ link: readLink(stateDir)!, service, log: (line) => void (logged += line) });
};
const round = async () => expect(await link.round()).toBe("ok");

async function call(method: string, path: string, body?: unknown) {
  const res = await realFetch(hub.url + path, {
    method,
    headers: { ...owner, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const reply = (await res.json()) as any;
  expect(res.status, `${method} ${path} ${JSON.stringify(reply)}`).toBe(200);
  return reply;
}
const mintCode = () => createHelperStore(dir).mintCode("h1").code;
const listed = async () => (await call("GET", "/v1/wolves/w1/connections")).connections as any[];
const connectionOf = async (id: string) => (await listed()).find((c) => c.id === id);
const detail = () => call("GET", "/v1/wolves/w1/connections/cn-a");

async function create(id = "cn-a") {
  const changeId = `ch-${id}`;
  const context = helperKeySealContext({
    hostId: "h1",
    user: "alpha",
    changeId,
    service: id,
    serviceKind: "other",
    address: URL_A,
    header: "Authorization",
  });
  await call("POST", "/v1/wolves/w1/connections", {
    ...{ id, service: "other", name: id, url: URL_A, keyHeader: "Authorization", runsOn: "helper", changeId, fingerprint },
    sealed: await seal(helperKey, { ...context, key: "made-up-key", issuedAt: Date.now() }),
  });
}
const putRule = (mode: "allow" | "off") =>
  call("PUT", "/v1/wolves/w1/connections/cn-a/rules", { rules: [mode === "off" ? { tool: "read", mode } : { tool: "read", mode, hash: HASH }] });

async function onComputer(op: "approve" | "reject") {
  const list = (await service({ root: true }, { op: "list" })) as any;
  for (const { changeId, sha256 } of list.changes) {
    const reply = await service({ root: true }, { op, changeId, ...(op === "approve" ? { sha256, stateHash: list.stateHash, inWolfFiles: false } : {}) });
    expect(reply).toMatchObject({ ok: true });
  }
}
async function connect() {
  await create();
  await round();
  await onComputer("approve");
  await round();
  await toolsPublished();
}
const toolsPublished = () => vi.waitFor(async () => expect((await detail()).tools).toHaveLength(1));
const held = async () => {
  const reply = (await service({ operator: false, user: "alpha" }, { op: "list" })) as any;
  return reply.services.map((s: any) => [s.service, s.tools.map((t: any) => `${t.tool}:${t.mode}`)]);
};
const version = async () => ((await service({ operator: true }, { op: "status" })) as any).version as number;

beforeEach(async () => {
  lost = undefined;
  failing = undefined;
  logged = "";
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (lost === `${init?.method} ${url.split("/").at(-1)}`) return Promise.reject(new TypeError("fetch failed"));
    if (failing === `${init?.method} ${url.split("/").at(-1)}`) return Promise.resolve(new Response("{}", { status: 503 }));
    return realFetch(url, init);
  });
  dir = mkdtempSync(join(tmpdir(), "hubd-link-"));
  stateDir = join(dir, "locked");
  hub = await startHub();
  ({ operator: owner } = await standardCast(hub));
  await registerWolfOnHost(hub, owner, "w1", "h1");
  helperKey = await initState(stateDir, "helper-installed");
  fingerprint = await keyFingerprint(helperKey);
  const signer = loadOrCreateHelperKey(dir);
  const made = await enrol(stateDir, { hostId: "h1", wolves: WOLVES }, { url: hub.url, fingerprint: signer.fingerprint, code: mintCode() });
  config = { format: 1, hostId: "h1", helperId: made.helperId, wolves: WOLVES, hubKey: createPublicKey(made.hubKey) };
  takeEnrolment(stateDir, made.helperId);
  boot();
});
afterEach(async () => {
  await hub.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

describe("the helper's link to the hub", () => {
  it("applies a change once, tells the hub and publishes the tools", async () => {
    await create();
    await round();
    expect(await connectionOf("cn-a")).toMatchObject({ state: "waiting", waiting: true });
    await onComputer("approve");
    await round();
    expect(await connectionOf("cn-a")).toMatchObject({ state: "connected" });
    await toolsPublished();
    expect((await detail()).tools.map((t: any) => t.tool ?? t.name)).toEqual(["read"]);
    expect(await service.outbox()).toEqual([]);
    const after = await version();
    await round();
    expect(await version()).toBe(after);
  });

  it("answers a change sent again from its record and does not apply it twice", async () => {
    await connect();
    const before = await version();
    await putRule("off");
    const delivered = vi.spyOn(service, "deliver");
    failing = "POST ack";
    expect(await link.round()).toBe("unsent");
    expect(await link.round()).toBe("unsent");
    expect(delivered).toHaveBeenCalledTimes(2);
    expect(await version()).toBe(before + 1);
    expect(await service.outbox()).toMatchObject([{ outcome: "applied" }]);
    failing = undefined;
    await round();
    expect(await connectionOf("cn-a")).not.toHaveProperty("helperRefusal");
    expect((await detail()).tools.map((t: any) => t.mode)).toEqual(["off"]);
  });

  it("keeps its answer when a change it applied comes again after it expired", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await connect();
    await putRule("off");
    let delivered: any;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url.endsWith("/ack")) return new Response("{}", { status: 503 });
      const reply = await realFetch(url, init);
      if (url.endsWith("/changes")) delivered = (await reply.clone().json()).changes[0] ?? delivered;
      return reply;
    });
    await link.round();
    vi.setSystemTime(Date.now() + 25 * 60 * 60_000);
    expect(await service.deliver(delivered)).toMatchObject({ outcome: "applied" });
  });

  it.each([
    ["the helper", async () => boot()],
    [
      "the hub",
      async () => {
        await restartHub();
      },
    ],
  ])("ends the same when %s restarts between the steps of a connection", async (_side, restart) => {
    await create();
    await restart();
    lost = "POST ack";
    await link.round();
    await restart();
    lost = undefined;
    await round();
    await restart();
    await onComputer("approve");
    await restart();
    lost = "POST ack";
    await link.round();
    await restart();
    lost = undefined;
    await round();
    expect(await connectionOf("cn-a")).toMatchObject({ state: "connected" });
    expect(await held()).toEqual([["cn-a", []]]);
    expect(await version()).toBe(1);
  });

  it("catches up after an outage with what was confirmed and disconnected on the computer", async () => {
    await connect();
    await create("cn-b");
    await round();
    const port = Number(new URL(hub.url).port);
    await hub.close();
    await onComputer("approve");
    expect(await service({ root: true }, { op: "disconnect", user: "alpha", service: "cn-a" })).toEqual({ ok: true });
    expect(await link.round()).toBe("retry");
    hub = await startHub(port);
    await round();
    expect(await connectionOf("cn-b")).toMatchObject({ state: "connected" });
    expect(await connectionOf("cn-a")).toMatchObject({ state: "key_failed", failure: { message: expect.stringContaining("Removed on the computer") } });
    expect((await held()).map(([id]: [string]) => id)).toEqual(["cn-b"]);
  });

  it.each([
    ["and already reported", true],
    ["and not yet reported", false],
  ])("reads removed for a service disconnected on the computer %s before enrolling again", async (_when, reported) => {
    await connect();
    await service({ root: true }, { op: "disconnect", user: "alpha", service: "cn-a" });
    if (reported) await round();
    const signer = loadOrCreateHelperKey(dir);
    const made = await enrol(stateDir, { hostId: "h1", wolves: WOLVES }, { url: hub.url, fingerprint: signer.fingerprint, code: mintCode() });
    config = { ...config, helperId: made.helperId };
    takeEnrolment(stateDir, made.helperId);
    boot();
    await round();
    expect(await connectionOf("cn-a")).toMatchObject({ state: "key_failed", failure: { message: expect.stringContaining("Removed on the computer") } });
  });

  const enrolAgain = async (before = async () => {}) => {
    const signer = loadOrCreateHelperKey(dir);
    const made = await enrol(stateDir, config, { url: hub.url, fingerprint: signer.fingerprint, code: mintCode() });
    config = { ...config, helperId: made.helperId };
    takeEnrolment(stateDir, made.helperId);
    boot();
    await before();
    await round();
  };
  const modes = async () => (await detail()).tools.map((t: any) => t.mode);

  it("shows an Allow confirmed on the computer whose answer had not arrived before enrolling again", async () => {
    await connect();
    await putRule("allow");
    await round();
    await onComputer("approve");
    await enrolAgain();
    expect(await held()).toEqual([["cn-a", ["read:allow"]]]);
    expect(await modes()).toEqual(["allow"]);
  });

  it("sends the answers it still owes although its old link is gone", async () => {
    await connect();
    await putRule("allow");
    await round();
    await onComputer("approve");
    expect(service.report()).toMatchObject({ unsent: true });
    rmSync(join(stateDir, "link.json"));
    await enrolAgain();
    expect(await modes()).toEqual(["allow"]);
  });

  it("sends a key asked for before a new helper's first call, after the old one was revoked", async () => {
    await connect();
    createHelperStore(dir).revoke(config.helperId);
    await enrolAgain(() => create("cn-b"));
    expect(await connectionOf("cn-b")).toMatchObject({ waiting: true });
  });

  it("knows the blocks in force after enrolling again, so lifting one shows as not yet done", async () => {
    await connect();
    const block = async (...list: string[]) => {
      const etag = (await realFetch(`${hub.url}/v1/pack`, { headers: owner })).headers.get("etag")!;
      const patch = { serviceBlocks: list.map((service) => ({ service })) };
      const res = await realFetch(`${hub.url}/v1/pack`, {
        method: "PATCH",
        headers: { ...owner, "Content-Type": "application/json", "If-Match": etag },
        body: JSON.stringify({ patch }),
      });
      expect(res.status).toBe(200);
    };
    await block("https://one.example.com");
    await round();
    await enrolAgain(() => block("https://two.example.com"));
    const { blocks } = (await service({ root: true }, { op: "list" })) as any;
    expect(blocks).toContainEqual({ service: "https://two.example.com" });
    expect((await call("GET", "/v1/wolves/w1/connections")).pendingBlocks?.removed).toEqual([{ service: "https://one.example.com" }]);
  });

  it("tells the hub that a change was rejected on the computer", async () => {
    await create();
    await round();
    await onComputer("reject");
    await round();
    expect(await connectionOf("cn-a")).toMatchObject({ state: "key_failed", helperRefusal: "rejected" });
  });

  it("tells the hub that a waiting change expired", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await create();
    await round();
    vi.setSystemTime(Date.now() + 25 * 60 * 60_000);
    expect(await service.outbox()).toMatchObject([{ changeId: "ch-cn-a", outcome: "refused", code: "expired" }]);
  });

  it("does not call a change superseded that a disconnect on the computer dropped", async () => {
    await connect();
    await putRule("allow");
    await round();
    await service({ root: true }, { op: "disconnect", user: "alpha", service: "cn-a" });
    expect(await service.outbox()).toMatchObject([{ outcome: "refused", code: "computer-changed" }]);
  });

  it("keeps nothing from a hub whose key has another fingerprint, and a code works once", async () => {
    const other = join(dir, "other");
    await initState(other, "helper-installed");
    const identity = { hostId: "h1", wolves: WOLVES };
    const code = mintCode();
    await expect(enrol(other, identity, { url: hub.url, fingerprint: "0".repeat(64), code })).rejects.toThrow("does not have that fingerprint");
    expect(existsSync(join(other, "link.json"))).toBe(false);
    expect(loadState(other, "helper-installed").ok).toBe(true);
    const right = loadOrCreateHelperKey(dir).fingerprint;
    await expect(enrol(other, identity, { url: hub.url, fingerprint: right, code })).rejects.toThrow("did not take the code");
  });

  it("does not send its token over plain http to another computer", async () => {
    const enrolment = { url: "http://hub.example.com", fingerprint: "0".repeat(64), code: mintCode() };
    await expect(enrol(stateDir, { hostId: "h1", wolves: WOLVES }, enrolment)).rejects.toThrow("https://");
  });

  it("stops for good when the hub no longer knows it, says that keys are still held, and keeps them", async () => {
    await connect();
    createHelperStore(dir).revoke(config.helperId);
    expect(await link.round()).toBe("refused");
    expect(logged).toContain("Keys are still held on this computer");
    lost = "PUT status";
    expect(await link.round()).toBe("refused");
    expect(await held()).toEqual([["cn-a", []]]);
  });

  it("does not take a delivery that is larger than the limit", async () => {
    await create();
    const huge = `{"changes":[],"declined":[]}${" ".repeat(5 * 1024 * 1024)}`;
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => (url.endsWith("/changes") ? Promise.resolve(new Response(huge)) : realFetch(url, init)));
    expect(await link.round()).toBe("retry");
    expect(await version()).toBe(0);
  });
});

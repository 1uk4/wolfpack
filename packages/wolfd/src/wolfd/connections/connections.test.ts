import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectionSealContext, seal as sealKey } from "@wolfpack/client/runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeService } from "./__fixtures__/service.js";
import { connectionsHub, seal } from "../adapters/connections.js";
import { createConnections, type Connections } from "./connections.js";

const disk = vi.hoisted(() => ({ failSyncAfter: "", armed: false }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    renameSync: (from: string, to: string) => {
      fs.renameSync(from, to);
      if (disk.failSyncAfter && to.endsWith(disk.failSyncAfter)) disk.armed = true;
    },
    fsyncSync: (fd: number) => {
      if (disk.armed && fs.fstatSync(fd).isDirectory()) {
        disk.armed = false;
        disk.failSyncAfter = "";
        throw Object.assign(new Error("sync failed"), { code: "EIO" });
      }
      fs.fsyncSync(fd);
    },
  };
});

const OLD = "old-service-key-0001";
const NEW = "new-service-key-0002";
const BAD = "bad-service-key-0003";

async function fakeHub() {
  const hub = {
    down: false,
    stall: false,
    stalled: 0,
    refuseCatalogue: false,
    cataloguePosts: 0,
    heldCatalogue: undefined as Promise<void> | undefined,
    loseAcks: false,
    publicKeys: [] as string[],
    changes: [] as Record<string, unknown>[],
    rules: [] as { id: string; service: "other"; allow: { tool: string; hash: string }[]; ask?: { tool: string; hash: string }[] }[],
    blocks: [] as { service: string; tool?: string }[],
    acks: [] as { changeId: string; body: unknown }[],
    catalogues: [] as { tools: { name: string }[] }[],
    statuses: [] as unknown[],
    url: "",
    close: async () => {},
  };
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    if (hub.down) return void req.socket.destroy();
    const body = raw ? JSON.parse(raw) : {};
    const path = req.url!.replace("/v1/wolves/w1/", "");
    const reply = (value: unknown, status = 200) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (hub.stall && path === "connection-changes") {
      hub.stalled++;
      res.writeHead(200, { "content-type": "application/json" });
      return void res.write("{");
    }
    if (path.endsWith("/catalogue")) {
      hub.cataloguePosts++;
      const held = hub.heldCatalogue;
      hub.heldCatalogue = undefined;
      await held;
      if (hub.refuseCatalogue) return reply({ error: { code: "internal", message: "no" } }, 500);
    }
    if (path === "connection-key") {
      hub.publicKeys.push(body.publicKey);
      return reply({ fingerprint: "0123456789abcdef" });
    }
    if (path === "connection-changes") return reply({ changes: hub.changes });
    if (path === "connection-rules") return reply({ connections: hub.rules.map(({ ask: _ask, ...r }) => r), blocks: hub.blocks });
    if (path === "connection-rules?include=ask") return reply({ connections: hub.rules, blocks: hub.blocks });
    const ack = /^connection-changes\/(.+)\/ack$/.exec(path);
    if (ack) {
      if (hub.loseAcks) return void req.socket.destroy();
      hub.acks.push({ changeId: ack[1]!, body });
      hub.changes = hub.changes.filter((c) => c.changeId !== ack[1]);
      return reply({ ok: true });
    }
    if (path.endsWith("/catalogue")) hub.catalogues.push(body);
    if (path.endsWith("/status")) hub.statuses.push(body);
    reply({ ok: true });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  hub.url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  hub.close = () =>
    new Promise((done) => {
      server.closeAllConnections();
      server.close(() => done());
    });
  return hub;
}

let den = "";
let hub: Awaited<ReturnType<typeof fakeHub>>;
let service: Awaited<ReturnType<typeof fakeService>>;
let logs: string[];
let running: Connections[] = [];
let clock = 0;

beforeEach(async () => {
  den = mkdtempSync(join(tmpdir(), "wolfd-conn-"));
  hub = await fakeHub();
  clock = 1_000_000;
  logs = [];
  service = await fakeService();
  service.state.rejected.add(BAD);
});
afterEach(async () => {
  await Promise.all(running.splice(0).map((c) => c.stop()));
  for (const key of [OLD, NEW, BAD]) expect(logs.join("\n")).not.toContain(key);
  await hub.close();
  await service.close();
  rmSync(den, { recursive: true, force: true });
});

function wolfd(): Connections {
  const c = createConnections({
    den,
    wolf: "w1",
    hub: connectionsHub({ url: hub.url, token: "t" }, "w1"),
    seal,
    log: (l) => logs.push(l),
    connect: service.connect,
    now: () => clock,
  });
  running.push(c);
  return c;
}

async function keyChange(
  changeId: string,
  key: string,
  {
    sealedFor = {},
    id = "cn-a",
    issuedAt = ++clock,
    held = false,
  }: { sealedFor?: { connectionId?: string }; id?: string; issuedAt?: number; held?: boolean } = {},
) {
  const c = { connectionId: id, changeId, url: service.url, keyHeader: "Authorization", privateOrigin: service.origin };
  const context = connectionSealContext({ ...c, ...sealedFor, wolf: "w1" });
  const change = { kind: "key", service: "other", ...c, sealed: await sealKey(hub.publicKeys.at(-1)!, { ...context, key, issuedAt }) };
  if (!held) hub.changes.push(change);
  hub.rules = [{ id, service: "other", allow: [] }];
  return change;
}

const file = (name: string) => join(den, "connections", name);
const storedKey = () => JSON.parse(readFileSync(file("cn-a.json"), "utf8")).key;
const mode = (path: string) => statSync(path).mode & 0o777;
const lastAck = () => hub.acks.at(-1)?.body;
const disconnect = (changeId: string) => ({ kind: "disconnect", connectionId: "cn-a", changeId });
const MINUTE = 60_000;

function hold(method: string) {
  let release = () => {};
  service.state.hold[method] = new Promise<void>((done) => (release = done));
  return () => {
    service.state.hold[method] = undefined;
    release();
  };
}

async function connected(): Promise<Connections> {
  const c = wolfd();
  await c.sync();
  await keyChange("ch-1", OLD);
  await c.sync();
  return c;
}

describe("service keys on the wolf", () => {
  it("stores a delivered key privately, acknowledges, publishes the tools and keeps the folder out of den sync", async () => {
    writeFileSync(join(den, ".stignore"), "!/connections\n");
    await connected();
    expect(lastAck()).toEqual({ ok: true });
    expect(storedKey()).toBe(OLD);
    expect([mode(join(den, "connections")), mode(file("cn-a.json")), mode(file("keypair.json")), mode(file("used.json"))]).toEqual([
      0o700, 0o600, 0o600, 0o600,
    ]);
    expect(hub.catalogues.at(-1)!.tools.map((t) => t.name)).toEqual(["read"]);
    expect(readFileSync(join(den, ".stignore"), "utf8")).toBe("/connections\n!/connections\n");
  });

  it("refuses a key sealed for another connection", async () => {
    const c = wolfd();
    await c.sync();
    await keyChange("ch-1", OLD, { sealedFor: { connectionId: "cn-other" } });
    await c.sync();
    expect(lastAck()).toMatchObject({ ok: false, reason: "bad_seal" });
    expect(existsSync(file("cn-a.json"))).toBe(false);
  });

  it("refuses a change id used before, also after a restart", async () => {
    const c = wolfd();
    await c.sync();
    const first = await keyChange("ch-1", OLD);
    await c.sync();
    await keyChange("ch-2", NEW);
    await c.sync();
    await c.stop();
    hub.changes.push(first);
    await wolfd().sync();
    expect(lastAck()).toMatchObject({ ok: false, reason: "replay" });
    expect(storedKey()).toBe(NEW);
  });

  it("keeps the old key working when the new one fails its check", async () => {
    const c = await connected();
    await keyChange("ch-2", BAD);
    await c.sync();
    expect(lastAck()).toMatchObject({ ok: false, reason: "rejected_key" });
    expect(storedKey()).toBe(OLD);
    expect((await c.tools("cn-a", { fresh: true })).map((t) => t.name)).toEqual(["read"]);
  });

  it("sends a lost acknowledgement again without checking the key again", async () => {
    const c = wolfd();
    await c.sync();
    await keyChange("ch-1", OLD);
    hub.loseAcks = true;
    await expect(c.sync()).rejects.toThrow("fetch failed");
    await c.stop();
    hub.loseAcks = false;
    const listed = service.state.listed;
    service.state.rejected.add(OLD);
    await wolfd().sync();
    expect(lastAck()).toEqual({ ok: true });
    expect(storedKey()).toBe(OLD);
    expect(service.state.listed).toBe(listed);
  });

  it("keeps the old key and reports the failure when it stopped during a check", async () => {
    const c = await connected();
    await keyChange("ch-2", NEW);
    service.state.hang = true;
    c.start();
    await expect.poll(() => readFileSync(file("used.json"), "utf8")).toContain("ch-2");
    await c.stop();
    service.state.hang = false;
    await wolfd().sync();
    expect(lastAck()).toMatchObject({ ok: false, reason: "store_failed" });
    expect(storedKey()).toBe(OLD);
  });

  it("removes the key on disconnect, also one made while it was not running", async () => {
    const c = await connected();
    await c.stop();
    hub.changes.push({ kind: "disconnect", connectionId: "cn-a", changeId: "ch-off" });
    await wolfd().sync();
    expect(existsSync(file("cn-a.json"))).toBe(false);
    expect(lastAck()).toEqual({ ok: true });
  });

  it("wipes nothing for an unreachable or a reset hub, and registers the same public key again", async () => {
    const c = await connected();
    hub.down = true;
    clock += 3_600_000;
    await expect(c.sync()).rejects.toThrow("fetch failed");
    hub.down = false;
    hub.rules = [];
    hub.publicKeys.splice(1);
    await c.sync();
    expect(storedKey()).toBe(OLD);
    expect(hub.publicKeys).toEqual([hub.publicKeys[0], hub.publicKeys[0]]);
  });

  it("does not make a new keypair while it holds service keys", async () => {
    const c = await connected();
    await c.stop();
    rmSync(file("keypair.json"));
    const registered = hub.publicKeys.length;
    await keyChange("ch-2", NEW);
    await wolfd().sync();
    expect(lastAck()).toMatchObject({ ok: false, reason: "store_failed", message: expect.stringContaining("keypair.json is missing") });
    expect(existsSync(file("keypair.json"))).toBe(false);
    expect(hub.publicKeys).toHaveLength(registered);
  });

  it.each([
    ["open to others", () => chmodSync(file("keypair.json"), 0o644)],
    [
      "a symlink",
      () => {
        writeFileSync(join(den, "elsewhere"), readFileSync(file("keypair.json")), { mode: 0o600 });
        rmSync(file("keypair.json"));
        symlinkSync(join(den, "elsewhere"), file("keypair.json"));
      },
    ],
  ])("registers no key when the keypair file is %s", async (_, spoil) => {
    const c = wolfd();
    await c.sync();
    await c.stop();
    spoil();
    await wolfd().sync();
    expect(hub.publicKeys).toHaveLength(1);
    expect(logs.join("\n")).toContain("keypair.json");
  });

  it("refuses a connection folder that others can read", async () => {
    mkdirSync(join(den, "connections"));
    chmodSync(join(den, "connections"), 0o755);
    await wolfd().sync();
    expect(hub.publicKeys).toHaveLength(0);
  });

  it("reports a key that stops working, and that it works again", async () => {
    const c = await connected();
    service.state.rejected.add(OLD);
    await expect(c.tools("cn-a", { fresh: true })).rejects.toThrow("key");
    service.state.rejected.delete(OLD);
    await c.tools("cn-a", { fresh: true });
    expect(hub.statuses).toMatchObject([{ state: "key_failed", reason: "rejected_key" }, { state: "connected" }]);
  });

  it("calls only what the rules allow, against the listed definition", async () => {
    const c = await connected();
    const [read] = await c.tools("cn-a");
    const rule = { allow: true, definitionHash: read!.hash };
    expect(await c.call("cn-a", "read", {}, { rule, blocked: [] })).toMatchObject({ status: "done", text: "data" });
    expect(await c.call("cn-a", "read", {}, { rule, blocked: ["read"] })).toMatchObject({ status: "not_sent", refusal: "blocked" });
    const stale = { allow: true, definitionHash: "0".repeat(64) };
    expect(await c.call("cn-a", "read", {}, { rule: stale, blocked: [] })).toMatchObject({ status: "not_sent", refusal: "changed" });
    expect(service.state.calls).toBe(1);
  });

  it.each([
    ["old", -6],
    ["from the future", 6],
  ])("refuses a key that is too %s", async (_, minutes) => {
    const c = wolfd();
    await c.sync();
    await keyChange("ch-1", OLD, { issuedAt: clock + minutes * MINUTE });
    await c.sync();
    expect(lastAck()).toMatchObject({ ok: false, reason: "replay", message: expect.stringContaining("expired") });
    expect(existsSync(file("cn-a.json"))).toBe(false);
  });

  it("refuses a held-back key issued before the one in use, also after a restart", async () => {
    const c = wolfd();
    await c.sync();
    const held = await keyChange("ch-1", OLD, { held: true });
    clock += 1000;
    await keyChange("ch-2", NEW);
    await c.sync();
    await c.stop();
    hub.changes.push(held);
    await wolfd().sync();
    expect(lastAck()).toMatchObject({ ok: false, reason: "replay" });
    expect(storedKey()).toBe(NEW);
  });

  it("never takes a key for a disconnected connection again, but takes a re-add from a browser whose clock is behind", async () => {
    const c = await connected();
    const held = await keyChange("ch-2", NEW, { held: true, issuedAt: clock + 1000 });
    hub.changes.push(disconnect("ch-off"));
    await c.sync();
    await c.stop();
    hub.changes.push(held);
    const again = wolfd();
    await again.sync();
    expect(lastAck()).toMatchObject({ ok: false, reason: "replay" });
    expect(existsSync(file("cn-a.json"))).toBe(false);
    await keyChange("ch-3", NEW, { id: "cn-b", issuedAt: clock - 4 * MINUTE });
    await again.sync();
    expect(lastAck()).toEqual({ ok: true });
  });

  it("does not let junk changes push a used change id out", async () => {
    const c = await connected();
    service.state.rejected.add(NEW);
    const refusedOnce = await keyChange("ch-2", NEW);
    await c.sync();
    service.state.rejected.delete(NEW);
    for (let i = 0; i < 1001; i++) hub.changes.push({ ...refusedOnce, changeId: `ch-junk-${i}`, sealed: "v1.junk" });
    hub.changes.push(refusedOnce);
    await c.sync();
    expect(lastAck()).toMatchObject({ ok: false, reason: "rejected_key" });
    expect(storedKey()).toBe(OLD);
  }, 60_000);

  it.each([
    ["listing the tools", "tools/list"],
    ["connecting", "server/discover"],
  ])("sends no call with the old key once a disconnect is acknowledged while %s", async (_, method) => {
    const c = await connected();
    const [read] = await c.tools("cn-a");
    if (method === "tools/list") clock += 6 * MINUTE;
    const release = hold(method);
    const outcome = c.call("cn-a", "read", {}, { rule: { allow: true, definitionHash: read!.hash }, blocked: [] });
    await expect.poll(() => service.state.waiting).toContain(method);
    hub.changes.push(disconnect("ch-off"));
    await c.sync();
    expect(lastAck()).toEqual({ ok: true });
    release();
    expect(await outcome).toMatchObject({ status: "not_sent" });
    expect(service.state.calls).toBe(0);
  });

  it("lets a call that was already sent finish across a disconnect", async () => {
    const c = await connected();
    const [read] = await c.tools("cn-a");
    const release = hold("tools/call");
    const outcome = c.call("cn-a", "read", {}, { rule: { allow: true, definitionHash: read!.hash }, blocked: [] });
    await expect.poll(() => service.state.calls).toBe(1);
    hub.changes.push(disconnect("ch-off"));
    await c.sync();
    release();
    expect(await outcome).toMatchObject({ status: "done" });
  });

  it("handles a disconnect before the key checks delivered with it", async () => {
    const c = await connected();
    await keyChange("ch-2", NEW, { id: "cn-b" });
    hub.changes.push(disconnect("ch-off"));
    await c.sync();
    expect(hub.acks.slice(-2).map((a) => a.changeId)).toEqual(["ch-off", "ch-2"]);
  });

  it("does not wait for a slow tool refresh", async () => {
    const c = await connected();
    clock += 6 * MINUTE;
    const release = hold("tools/list");
    const done = await Promise.race([c.sync().then(() => "done"), new Promise((r) => setTimeout(() => r("stuck"), 1500))]);
    release();
    expect(done).toBe("done");
  });

  it("acknowledges a saved key as saved when recording the result fails", async () => {
    const c = wolfd();
    await c.sync();
    await keyChange("ch-1", OLD);
    service.state.onList = () => {
      rmSync(file("used.json"));
      mkdirSync(file("used.json"));
    };
    await c.sync();
    expect(lastAck()).toEqual({ ok: true });
    expect(storedKey()).toBe(OLD);
  });

  it("uses the new key when syncing the folder fails after the key was put in place", async () => {
    const c = await connected();
    await keyChange("ch-2", NEW);
    disk.failSyncAfter = "cn-a.json";
    await c.sync();
    expect(lastAck()).toEqual({ ok: true });
    service.state.rejected.add(OLD);
    expect(await c.tools("cn-a", { fresh: true })).toHaveLength(1);
  });

  it("removes a leftover temporary file", async () => {
    const c = await connected();
    await c.stop();
    writeFileSync(file("cn-a.json.tmp"), OLD, { mode: 0o600 });
    await wolfd().sync();
    expect(existsSync(file("cn-a.json.tmp"))).toBe(false);
  });

  it("creates a missing .stignore, and restores the line before saving a key, keeping the file's mode", async () => {
    const c = await connected();
    const ignore = join(den, ".stignore");
    expect(readFileSync(ignore, "utf8")).toBe("/connections\n");
    writeFileSync(ignore, "*.log\n");
    chmodSync(ignore, 0o640);
    await keyChange("ch-2", NEW);
    await c.sync();
    expect(readFileSync(ignore, "utf8")).toBe("/connections\n*.log\n");
    expect(mode(ignore)).toBe(0o640);
  });

  it("does not replace a linked .stignore, and saves no key past it", async () => {
    writeFileSync(join(den, "shared-ignore"), "*.log\n");
    symlinkSync(join(den, "shared-ignore"), join(den, ".stignore"));
    const c = wolfd();
    await c.sync();
    expect(lstatSync(join(den, ".stignore")).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(den, "shared-ignore"), "utf8")).toBe("*.log\n");
    expect(logs.join("\n")).toContain(".stignore is a link");
    expect(hub.publicKeys).toHaveLength(0);
  });

  it("offers approval for a private address over plain http", async () => {
    const c = wolfd();
    await c.sync();
    const context = { connectionId: "cn-a", changeId: "ch-1", url: service.url, keyHeader: "Authorization" };
    const sealed = await sealKey(hub.publicKeys.at(-1)!, { ...connectionSealContext({ ...context, wolf: "w1" }), key: OLD, issuedAt: clock });
    hub.changes.push({ kind: "key", service: "other", ...context, sealed });
    await c.sync();
    expect(lastAck()).toMatchObject({ ok: false, reason: "private_network" });
  });

  it("gives up on a hub that stops mid-answer or answers too much, and stops without waiting for it", async () => {
    hub.stall = true;
    const api = connectionsHub({ url: hub.url, token: "t" }, "w1", { timeoutMs: 200 });
    await expect(api.changes()).rejects.toThrow("response is not JSON");
    hub.stall = false;
    hub.changes.push({ junk: "x".repeat(2000) });
    await expect(connectionsHub({ url: hub.url, token: "t" }, "w1", { maxBytes: 1000 }).changes()).rejects.toThrow("response is not JSON");
    hub.changes = [];
    hub.stall = true;
    const c = wolfd();
    c.start();
    await expect.poll(() => hub.stalled).toBeGreaterThan(1);
    await c.stop();
  });

  it("waits longer before publishing a refused tool list again", async () => {
    hub.refuseCatalogue = true;
    const c = await connected();
    for (let i = 0; i < 3; i++) await c.sync();
    expect(hub.cataloguePosts).toBe(1);
    clock += 10 * MINUTE;
    await c.sync();
    expect(hub.cataloguePosts).toBeGreaterThan(1);
  });

  it("loads no connection while marks.json cannot be read, and loads them once it can", async () => {
    const c = await connected();
    await c.stop();
    const marks = readFileSync(file("marks.json"), "utf8");
    writeFileSync(file("marks.json"), "{broken");
    const again = wolfd();
    await again.sync();
    expect(again.connection("cn-a")).toBeUndefined();
    expect(logs.join("\n")).toContain("marks.json is not readable JSON");
    writeFileSync(file("marks.json"), marks);
    await again.sync();
    expect(again.connection("cn-a")).toEqual({ origin: service.origin });
  });

  it.each([
    ["a key it accepted", false],
    ["a connection it only retired", true],
  ])("refuses keys when marks.json is gone after %s", async (_, neverAccepted) => {
    const c = wolfd();
    await c.sync();
    if (!neverAccepted) {
      await keyChange("ch-1", OLD);
      await c.sync();
    }
    const held = await keyChange("ch-2", NEW, { held: true });
    hub.changes.push(disconnect("ch-off"));
    await c.sync();
    await c.stop();
    rmSync(file("marks.json"));
    hub.changes.push(held);
    const again = wolfd();
    await again.sync();
    expect(lastAck()).toMatchObject({ ok: false, reason: "store_failed" });
    expect(existsSync(file("cn-a.json"))).toBe(false);
    expect(logs.join("\n")).toContain("marks.json is missing");
    writeFileSync(file("marks.json"), "{}", { mode: 0o600 });
    await keyChange("ch-3", NEW, { id: "cn-b" });
    await again.sync();
    expect(lastAck()).toEqual({ ok: true });
  });

  it("loads no saved connection when marks.json is gone", async () => {
    const c = await connected();
    await c.stop();
    rmSync(file("marks.json"));
    rmSync(file("used.json"));
    const again = wolfd();
    await again.sync();
    expect(again.connection("cn-a")).toBeUndefined();
  });

  it("stops recording made-up disconnects when full, takes no key then, and still records a real one", async () => {
    const c = await connected();
    const marks = () => JSON.parse(readFileSync(file("marks.json"), "utf8")) as Record<string, { disconnectedAt?: number }>;
    const filler = Object.fromEntries(Array.from({ length: 999 }, (_, i) => [`cn-old-${i}`, { disconnectedAt: 1 }]));
    writeFileSync(file("marks.json"), JSON.stringify({ ...marks(), ...filler }));
    const held = await keyChange("ch-2", NEW, { id: "cn-never", held: true });
    hub.changes.push({ kind: "disconnect", connectionId: "cn-never", changeId: "ch-off-never" });
    await c.sync();
    expect(Object.keys(marks())).toHaveLength(1000);
    hub.changes.push(held);
    await c.sync();
    expect(lastAck()).toMatchObject({ ok: false, reason: "store_failed" });
    expect(existsSync(file("cn-never.json"))).toBe(false);
    hub.changes.push(disconnect("ch-off"));
    await c.sync();
    expect(marks()["cn-a"]).toEqual({ disconnectedAt: clock });
    expect(marks()["cn-old-0"]).toEqual({ disconnectedAt: 1 });
  });

  it("still retries a newer tool list after an older publish finishes late", async () => {
    const c = await connected();
    let release = () => {};
    hub.heldCatalogue = new Promise<void>((done) => (release = done));
    const older = c.tools("cn-a", { fresh: true });
    await expect.poll(() => hub.cataloguePosts).toBe(2);
    hub.refuseCatalogue = true;
    await c.tools("cn-a", { fresh: true });
    hub.refuseCatalogue = false;
    release();
    await older;
    clock += MINUTE;
    await c.sync();
    expect(hub.cataloguePosts).toBe(4);
  });

  it("logs a second hub outage too", async () => {
    const c = createConnections({ den, wolf: "w1", hub: connectionsHub({ url: hub.url, token: "t" }, "w1"), seal, log: (l) => logs.push(l), pollMs: 10 });
    running.push(c);
    const outages = () => logs.filter((l) => l.includes("cannot reach the hub")).length;
    hub.down = true;
    c.start();
    await expect.poll(outages).toBe(1);
    hub.down = false;
    const before = hub.publicKeys.length;
    await expect.poll(() => hub.publicKeys.length).toBeGreaterThan(before);
    hub.down = true;
    await expect.poll(outages).toBe(2);
  });
});

describe("running an approved call", () => {
  const approvedCall = { connectionId: "cn-a", tool: "read", args: {}, summary: "Read", emailGuests: false };
  const signal = () => new AbortController().signal;

  async function ready() {
    const c = await connected();
    const hash = (await c.toolHash("cn-a", "read", signal()))!;
    const rule = { tool: "read", hash };
    hub.rules = [{ id: "cn-a", service: "other", allow: [], ask: [rule] }];
    return { c, rule, hash, generation: c.credential("cn-a")!.generation };
  }

  it("calls a tool set to ask or to allow, and nothing that is off, changed or blocked now", async () => {
    const { c, rule, hash } = await ready();
    expect(await c.runFor(hash)(approvedCall, signal())).toMatchObject({ status: "done", text: "data" });
    hub.rules = [{ id: "cn-a", service: "other", allow: [rule] }];
    expect(await c.runFor(hash)(approvedCall, signal())).toMatchObject({ status: "done" });
    hub.rules = [{ id: "cn-a", service: "other", allow: [] }];
    expect(await c.runFor(hash)(approvedCall, signal())).toMatchObject({ status: "not_sent", refusal: "off" });
    hub.rules = [{ id: "cn-a", service: "other", allow: [], ask: [{ ...rule, hash: "0".repeat(64) }] }];
    expect(await c.runFor(hash)(approvedCall, signal())).toMatchObject({ status: "not_sent", refusal: "changed" });
    hub.rules = [{ id: "cn-a", service: "other", allow: [rule] }];
    for (const block of [{ service: service.origin, tool: "read" }, { service: service.origin }]) {
      hub.blocks = [block];
      expect(await c.runFor(hash)(approvedCall, signal())).toMatchObject({ status: "not_sent", refusal: "blocked" });
    }
    hub.blocks = [];
    const guarded = { ...approvedCall, precondition: { eventId: "ev-1", etag: '"1"' } };
    expect(await c.runFor(hash)(guarded, signal())).toMatchObject({ status: "not_sent" });
    expect(service.state.calls).toBe(2);
  });

  it("lists the tools anew for each hash, and gives up when the signal aborts", async () => {
    const { c, rule } = await ready();
    const listed = service.state.listed;
    expect(await c.toolHash("cn-a", "read", signal())).toBe(rule.hash);
    expect(service.state.listed).toBe(listed + 1);
    const release = hold("tools/list");
    const stop = new AbortController();
    const hash = c.toolHash("cn-a", "read", stop.signal);
    stop.abort();
    await expect(hash).rejects.toThrow("stopping");
    release();
  });

  it("sends nothing for a signal already aborted", async () => {
    const { c, hash } = await ready();
    expect(await c.runFor(hash)(approvedCall, AbortSignal.abort())).toMatchObject({ status: "not_sent" });
    expect(service.state.calls).toBe(0);
  });

  it.each([
    ["a disconnect", "tools/list", "not_sent", 0],
    ["a disconnect", "tools/call", "unknown", 1],
    ["a key replacement", "tools/list", "not_sent", 0],
    ["a key replacement", "tools/call", "unknown", 1],
  ] as const)("acknowledges %s during %s only once the run has settled", async (what, method, status, calls) => {
    const { c, generation, hash } = await ready();
    const release = hold(method);
    let settle = () => {};
    const settled = new Promise<void>((done) => (settle = done));
    let outcome: unknown;
    const use = c.withConnection("cn-a", generation, async (stop) => {
      outcome = await c.runFor(hash)(approvedCall, stop);
      await settled;
      return outcome;
    });
    await expect.poll(() => service.state.waiting).toContain(method);
    service.state.hold[method] = undefined;
    if (what === "a disconnect") hub.changes.push(disconnect("ch-off"));
    else await keyChange("ch-2", NEW);
    const acked = hub.acks.length;
    const synced = c.sync();
    await expect.poll(() => outcome).toMatchObject({ status });
    await new Promise((r) => setTimeout(r, 200));
    expect(hub.acks).toHaveLength(acked);
    let entered = false;
    expect(await c.withConnection("cn-a", generation, async () => (entered = true))).toBeUndefined();
    expect(entered).toBe(false);
    settle();
    await synced;
    expect(lastAck()).toEqual({ ok: true });
    release();
    await use;
    expect(service.state.calls).toBe(calls);
  });
});

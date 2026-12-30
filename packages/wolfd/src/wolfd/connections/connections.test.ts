import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectionSealContext, seal as sealKey } from "@wolfpack/client/runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeService } from "./__fixtures__/service.js";
import { connectionsHub, seal } from "../adapters/connections.js";
import { createConnections, type Connections } from "./connections.js";

const OLD = "old-service-key-0001";
const NEW = "new-service-key-0002";
const BAD = "bad-service-key-0003";

async function fakeHub() {
  const hub = {
    down: false,
    loseAcks: false,
    publicKeys: [] as string[],
    changes: [] as Record<string, unknown>[],
    rules: [] as { id: string; service: "other"; allow: never[] }[],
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
    if (path === "connection-key") {
      hub.publicKeys.push(body.publicKey);
      return reply({ fingerprint: "0123456789abcdef" });
    }
    if (path === "connection-changes") return reply({ changes: hub.changes });
    if (path === "connection-rules") return reply({ connections: hub.rules, blocks: [] });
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

async function keyChange(changeId: string, key: string, sealedFor: { connectionId?: string } = {}) {
  const c = { connectionId: "cn-a", changeId, url: service.url, keyHeader: "Authorization", privateOrigin: service.origin };
  const context = connectionSealContext({ ...c, ...sealedFor, wolf: "w1" });
  const change = { kind: "key", service: "other", ...c, sealed: await sealKey(hub.publicKeys.at(-1)!, { ...context, key, issuedAt: clock }) };
  hub.changes.push(change);
  hub.rules = [{ id: "cn-a", service: "other", allow: [] }];
  return change;
}

const file = (name: string) => join(den, "connections", name);
const storedKey = () => JSON.parse(readFileSync(file("cn-a.json"), "utf8")).key;
const mode = (path: string) => statSync(path).mode & 0o777;
const lastAck = () => hub.acks.at(-1)?.body;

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
    await keyChange("ch-1", OLD, { connectionId: "cn-other" });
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
    await wolfd().sync();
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
  });
});

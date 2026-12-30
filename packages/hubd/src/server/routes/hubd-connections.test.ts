import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { definitionHash } from "@wolfpack/gateway/definition-hash";
import { toolAskDigestInput } from "@wolfpack/protocol";
import { createTokenStore } from "../../services/auth/auth.js";
import { createHubServer, type HubServer } from "../../server.js";
import { bearer, mintScopedWorkerToken, standardCast } from "../../testing/tokens.js";
import { packFile } from "../../ports/layout.js";

let dir = "";
let hub: HubServer;
let owner: Record<string, string>;
let w1: Record<string, string>;
let w2: Record<string, string>;
let fingerprint = "";
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "hubd-conn-"));
  hub = await createHubServer({ dataDir: dir, port: 0 });
  ({ operator: owner, wolf: w1, wolf2: w2 } = await standardCast(hub));
  fingerprint = (await ok(w1, "PUT", "/v1/wolves/w1/connection-key", { publicKey: "A".repeat(43) })).fingerprint;
});
afterEach(async () => {
  await hub.close();
  rmSync(dir, { recursive: true, force: true });
});

async function call(who: Record<string, string>, method: string, path: string, body?: unknown) {
  const res = await fetch(hub.url + path, {
    method,
    headers: { ...who, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}
async function ok(who: Record<string, string>, method: string, path: string, body?: unknown) {
  const r = await call(who, method, path, body);
  expect(r.status, `${method} ${path} ${JSON.stringify(r.body)}`).toBe(200);
  return r.body;
}
const restart = async () => {
  await hub.close();
  hub = await createHubServer({ dataDir: dir, port: 0 });
};

const W1 = "/v1/wolves/w1";
const create = (id: string, changeId: string, extra: Record<string, unknown> = {}) =>
  call(owner, "POST", `${W1}/connections`, {
    id,
    changeId,
    service: "other",
    name: "Acme",
    url: "https://tools.example.com/mcp",
    fingerprint,
    sealed: `v1.SEALED-${changeId}`,
    ...extra,
  });
const ack = (changeId: string, body: unknown = { ok: true }) => ok(w1, "POST", `${W1}/connection-changes/${changeId}/ack`, body);
const connected = async (id = "cn-a", changeId = "ch-a") => {
  expect((await create(id, changeId)).status).toBe(200);
  await ack(changeId);
};
const HASH = "sha256:0123456789abcdef";
const publish = (tools: [string, string][], id = "cn-a") =>
  ok(w1, "PUT", `${W1}/connections/${id}/catalogue`, {
    capturedAt: "2026-01-01T00:00:00.000Z",
    tools: tools.map(([name, hash]) => ({ name, hash, description: "d", hints: {}, schemaBytes: 2 })),
  });
const allow = (tool: string, hash = HASH, id = "cn-a") => call(owner, "PUT", `${W1}/connections/${id}/rules`, { rules: [{ tool, mode: "allow", hash }] });
const rules = () => call(w1, "GET", `${W1}/connection-rules`);
const statuses = async (id = "cn-a") => Object.fromEntries((await ok(owner, "GET", `${W1}/connections/${id}`)).tools.map((t: any) => [t.name, t.status]));
const one = async (id = "cn-a") => (await ok(owner, "GET", `${W1}/connections/${id}`)).connection;

function files(at = dir, out: Record<string, string> = {}): Record<string, string> {
  for (const e of readdirSync(at, { withFileTypes: true })) {
    const p = join(at, e.name);
    if (e.isDirectory()) files(p, out);
    else if (e.isFile()) out[p.slice(dir.length + 1)] = readFileSync(p, "utf8");
  }
  return out;
}
const holding = (text: string) =>
  Object.entries(files())
    .filter(([, v]) => v.includes(text))
    .map(([p]) => p);

const sealedDir = () => join(dir, "connections-sealed");
const unremovable = (name: string) => {
  rmSync(join(sealedDir(), name));
  mkdirSync(join(sealedDir(), name, "x"), { recursive: true });
};
const removable = (name: string) => {
  rmSync(join(sealedDir(), name), { recursive: true });
  writeFileSync(join(sealedDir(), name), "v1.LEFT");
};
const retire = async (wolf: string) => {
  const tag = (await fetch(`${hub.url}/v1/pack`, { headers: owner })).headers.get("etag")!;
  return call({ ...owner, "If-Match": tag }, "POST", `/v1/wolves/${wolf}/retire`, {});
};

async function retiredMidUpload(who: Record<string, string>, method: string, path: string, body: unknown): Promise<number> {
  const text = JSON.stringify(body);
  const req = request(hub.url + path, {
    method,
    headers: { ...who, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text), Expect: "100-continue" },
  });
  const status = new Promise<number>((done, fail) => {
    req.on("response", (res) => {
      res.resume();
      done(res.statusCode!);
    });
    req.on("error", fail);
  });
  await new Promise((done) => req.on("continue", () => done(undefined)));
  req.write(text.slice(0, 1));
  expect((await retire("w1")).status).toBe(200);
  req.end(text.slice(1));
  return status;
}

describe("service connections", () => {
  it("refuses every owner write and read to a wolf, a machine and a non-owner device", async () => {
    await connected();
    const store = createTokenStore(dir);
    const guest = store.redeem(store.mintPairingCode({ kind: "console" }).code, "guest", "console");
    const others = [w1, bearer(store.issue("wolf:w1@h1", "w").token), bearer(store.issue("machine:h1", "m").token), bearer(guest.token)];
    const writes: [string, string, unknown?][] = [
      ["GET", `${W1}/connections`],
      ["GET", `${W1}/connections/cn-a`],
      ["POST", `${W1}/connections`, {}],
      ["PUT", `${W1}/connections/cn-a/key`, {}],
      ["DELETE", `${W1}/connections/cn-a`],
      ["PUT", `${W1}/connections/cn-a/rules`, { rules: [{ tool: "t", mode: "off" }] }],
    ];
    for (const who of others) for (const [m, p, b] of writes) expect((await call(who, m, p, b)).status, `${m} ${p}`).toBe(403);
    expect((await one()).state).toBe("connected");
  });

  it("lets a wolf read and write only its own, and no owner token act as a wolf", async () => {
    await connected();
    const writes: [string, string, unknown?][] = [
      ["PUT", `${W1}/connection-key`, { publicKey: "B".repeat(43) }],
      ["GET", `${W1}/connection-changes`],
      ["POST", `${W1}/connection-changes/ch-a/ack`, { ok: true }],
      ["PUT", `${W1}/connections/cn-a/status`, { state: "key_failed", reason: "rejected_key" }],
      ["PUT", `${W1}/connections/cn-a/catalogue`, { capturedAt: "2026-01-01T00:00:00.000Z", tools: [] }],
      ["GET", `${W1}/connection-rules`],
    ];
    for (const who of [w2, owner]) for (const [m, p, b] of writes) expect((await call(who, m, p, b)).status, `${m} ${p}`).toBe(403);
  });

  it("holds sealed text only until the acknowledgement, in a private file, and never answers the owner with it", async () => {
    const made = await create("cn-a", "ch-a");
    const listed = await ok(owner, "GET", `${W1}/connections`);
    expect(JSON.stringify([made.body, listed])).not.toContain("SEALED");
    expect((await ok(w1, "GET", `${W1}/connection-changes`)).changes).toMatchObject([{ kind: "key", changeId: "ch-a", sealed: "v1.SEALED-ch-a" }]);
    const at = holding("SEALED-ch-a");
    expect(at).toEqual(["connections-sealed/w1.ch-a"]);
    expect(statSync(join(dir, at[0]!)).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, "connections-sealed")).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, "connections", "w1", "state.json")).mode & 0o777).toBe(0o600);
    await ack("ch-a");
    await ack("ch-a");
    expect(holding("SEALED")).toEqual([]);
    expect((await ok(w1, "GET", `${W1}/connection-changes`)).changes).toEqual([]);
    expect(await one()).toMatchObject({ state: "connected", keyPending: false });
  });

  it("keeps the old key when a replacement fails, and ignores a late acknowledgement of a replaced change", async () => {
    await connected();
    const replace = (changeId: string) => ok(owner, "PUT", `${W1}/connections/cn-a/key`, { changeId, fingerprint, sealed: `v1.SEALED-${changeId}` });
    await replace("ch-b");
    await replace("ch-c");
    expect(holding("SEALED-ch-b")).toEqual([]);
    await ack("ch-b", { ok: false, reason: "rejected_key" });
    expect(await one()).toMatchObject({ state: "connected", keyPending: true });
    await ack("ch-c", { ok: false, reason: "rejected_key" });
    expect(await one()).toMatchObject({ state: "connected", keyPending: false, failure: { reason: "rejected_key" } });
    expect(holding("SEALED")).toEqual([]);
  });

  it("refuses a used change id, a taken connection id, a stale fingerprint, an unknown wolf and the fifty-first connection", async () => {
    await connected();
    expect((await create("cn-b", "ch-a")).status).toBe(409);
    expect((await create("cn-a", "ch-b")).status).toBe(409);
    expect((await create("cn-b", "ch-b", { fingerprint: "0".repeat(16) })).status).toBe(409);
    expect((await call(owner, "GET", "/v1/wolves/nobody/connections")).status).toBe(404);
    for (let i = 1; i < 50; i++) expect((await create(`cn-${i}`, `ch-${i}`)).status).toBe(200);
    expect((await create("cn-over", "ch-over")).status).toBe(409);
  });

  it("drops a sealed key the wolf can no longer open when its public key changes", async () => {
    await create("cn-a", "ch-a");
    await ok(w1, "PUT", `${W1}/connection-key`, { publicKey: "B".repeat(43) });
    expect(holding("SEALED")).toEqual([]);
    expect(await one()).toMatchObject({ state: "key_failed", keyPending: false, failure: { reason: "bad_seal" } });
  });

  it("allows only a definition the owner saw, and shows a changed or vanished tool without touching the rule", async () => {
    await connected();
    await publish([
      ["read", HASH],
      ["__proto__", HASH],
    ]);
    expect((await allow("read", "sha256:ffffffffffffffff")).status).toBe(409);
    expect((await allow("nope")).status).toBe(409);
    expect(await statuses()).toEqual(
      Object.fromEntries([
        ["read", "off"],
        ["__proto__", "off"],
      ]),
    );
    expect((await allow("read")).status).toBe(200);
    expect((await allow("__proto__")).status).toBe(200);
    await publish([["read", "sha256:ffffffffffffffff"]]);
    const tools = (await ok(owner, "GET", `${W1}/connections/cn-a`)).tools;
    expect(tools.map((t: any) => [t.name, t.status])).toEqual([
      ["read", "changed"],
      ["__proto__", "unavailable"],
    ]);
    expect((await rules()).body.connections[0].allow).toEqual([
      { tool: "read", hash: HASH },
      { tool: "__proto__", hash: HASH },
    ]);
  });

  it("applies pack blocks by kind and by address over an allow, and fails the rules read when the pack cannot be read", async () => {
    await connected();
    await create("cn-p", "ch-p", { url: "https://mcp.posthog.com/mcp" });
    await publish([
      ["read", HASH],
      ["write", HASH],
    ]);
    await publish([["read", HASH]], "cn-p");
    await allow("read");
    await allow("write");
    await allow("read", HASH, "cn-p");
    const path = packFile(dir);
    const blocks = 'serviceBlocks:\n  - { service: "https://tools.example.com", tool: write }\n  - { service: posthog }\n';
    writeFileSync(path, readFileSync(path, "utf8") + blocks);
    expect(await statuses()).toEqual({ read: "allowed", write: "blocked" });
    expect(await statuses("cn-p")).toEqual({ read: "blocked" });
    expect((await rules()).body.blocks).toEqual([{ service: "https://tools.example.com", tool: "write" }, { service: "posthog" }]);
    writeFileSync(path, "serviceBlocks: [");
    const broken = await rules();
    expect(broken.status).toBe(502);
    expect(broken.body.blocks).toBeUndefined();
  });

  it("takes posthog only at PostHog's own address, and stores that address as posthog", async () => {
    expect((await create("cn-a", "ch-a", { service: "posthog" })).status).toBe(400);
    expect((await create("cn-a", "ch-a", { url: "http://mcp.posthog.com/mcp" })).status).toBe(400);
    expect((await create("cn-a", "ch-a", { url: "https://mcp.posthog.com./mcp" })).status).toBe(400);
    expect((await create("cn-a", "ch-a", { url: "https://mcp.posthog.com/mcp" })).body.connection.service).toBe("posthog");
  });

  it("hides a disconnected service from the rules at once, removes it on acknowledgement, and never revives its rules", async () => {
    await connected();
    await publish([["read", HASH]]);
    await allow("read");
    await ok(owner, "PUT", `${W1}/connections/cn-a/key`, { changeId: "ch-b", fingerprint, sealed: "v1.SEALED-ch-b" });
    expect((await ok(owner, "DELETE", `${W1}/connections/cn-a`)).connection.state).toBe("disconnecting");
    expect((await rules()).body.connections).toEqual([]);
    expect(holding("SEALED")).toEqual([]);
    const [change] = (await ok(w1, "GET", `${W1}/connection-changes`)).changes;
    expect(change).toMatchObject({ kind: "disconnect", connectionId: "cn-a" });
    await ack(change.changeId);
    expect((await ok(owner, "GET", `${W1}/connections`)).connections).toEqual([]);
    await connected("cn-a", "ch-c");
    expect((await rules()).body.connections).toEqual([{ id: "cn-a", service: "other", allow: [] }]);
  });

  it("survives a restart with its rules and pending change, and fails closed on a corrupt state file", async () => {
    await connected();
    await publish([["read", HASH]]);
    await allow("read");
    await create("cn-b", "ch-b");
    await restart();
    expect((await rules()).body.connections[0].allow).toEqual([{ tool: "read", hash: HASH }]);
    expect((await ok(w1, "GET", `${W1}/connection-changes`)).changes).toMatchObject([{ sealed: "v1.SEALED-ch-b" }]);
    writeFileSync(join(dir, "connections", "w1", "state.json"), "{");
    await restart();
    expect((await rules()).status).toBe(502);
    expect((await create("cn-c", "ch-c")).status).toBe(502);
    expect(readFileSync(join(dir, "connections", "w1", "state.json"), "utf8")).toBe("{");
  });

  it("forgets a removed wolf's connections, sealed text included", async () => {
    await create("cn-a", "ch-a");
    const tag = (await fetch(`${hub.url}/v1/pack`, { headers: owner })).headers.get("etag")!;
    await call({ ...owner, "If-Match": tag }, "POST", `${W1}/retire`, {});
    expect(holding("SEALED")).toEqual([]);
    expect(Object.keys(files()).filter((p) => p.startsWith("connections"))).toEqual([]);
  });

  it("answers not found to a create whose wolf was retired while the body was still arriving", async () => {
    const late = { id: "cn-z", changeId: "ch-z", service: "other", name: "Z", url: "https://tools.example.com/mcp", sealed: "v1.SEALED-z", fingerprint };
    expect(await retiredMidUpload(owner, "POST", `${W1}/connections`, late)).toBe(404);
    expect(Object.keys(files()).filter((p) => p.startsWith("connections"))).toEqual([]);
  });

  it("succeeds an acknowledgement whose sealed file cannot be deleted yet, and deletes it on the retry", async () => {
    await create("cn-a", "ch-a");
    chmodSync(sealedDir(), 0o500);
    await ack("ch-a");
    chmodSync(sealedDir(), 0o700);
    await ack("ch-a");
    expect(holding("SEALED")).toEqual([]);
  });

  it("finishes a disconnect's cleanup on the retry when a delete failed", async () => {
    await connected();
    await publish([["read", HASH]]);
    await ok(owner, "PUT", `${W1}/connections/cn-a/key`, { changeId: "ch-b", fingerprint, sealed: "v1.SEALED-ch-b" });
    unremovable("w1.ch-b");
    await ok(owner, "DELETE", `${W1}/connections/cn-a`);
    expect(existsSync(join(dir, "connections", "w1", "tools-cn-a.json"))).toBe(false);
    removable("w1.ch-b");
    await ok(owner, "DELETE", `${W1}/connections/cn-a`);
    expect(readdirSync(sealedDir())).toEqual([]);
  });

  it("prunes the other gone wolves when one wolf's file cannot be deleted", async () => {
    await create("cn-a", "ch-a");
    const other = (await ok(w2, "PUT", "/v1/wolves/w2/connection-key", { publicKey: "C".repeat(43) })).fingerprint;
    await ok(owner, "POST", "/v1/wolves/w2/connections", {
      id: "cn-b",
      changeId: "ch-b",
      service: "other",
      name: "B",
      url: "https://tools.example.com/mcp",
      fingerprint: other,
      sealed: "v1.SEALED-ch-b",
    });
    unremovable("w1.ch-a");
    await retire("w1");
    await retire("w2");
    expect(holding("SEALED")).toEqual([]);
    expect(existsSync(join(dir, "connections", "w2"))).toBe(false);
    expect(existsSync(join(dir, "connections", "w1"))).toBe(false);
  });

  it("treats every posthog.com host as PostHog, and no lookalike", async () => {
    const service = async (id: string, url: string) => (await create(`cn-${id}`, `ch-${id}`, { url })).body.connection?.service;
    expect(await service("a", "https://posthog.com/mcp")).toBe("posthog");
    expect(await service("b", "https://mcp-eu.posthog.com/mcp")).toBe("posthog");
    expect(await service("c", "https://evilposthog.com/mcp")).toBe("other");
    expect(await service("d", "https://posthog.com.example.org/mcp")).toBe("other");
    expect((await create("cn-e", "ch-e", { url: "http://eu.posthog.com/mcp" })).status).toBe(400);
    const dotted = await create("cn-f", "ch-f", { url: "https://tools.example.com./mcp" });
    expect([dotted.status, dotted.body.error.message]).toEqual([400, "the address's host must not end in a dot"]);
  });

  it("returns how many tools the wolf left out of its list", async () => {
    await connected();
    await ok(w1, "PUT", `${W1}/connections/cn-a/catalogue`, { capturedAt: "2026-01-01T00:00:00.000Z", tools: [], omitted: 7 });
    expect((await ok(owner, "GET", `${W1}/connections/cn-a`)).omitted).toBe(7);
  });

  it("clears the allows and drops the sealed keys when the wolf's key changes, and nothing when it is the same key", async () => {
    await connected();
    await publish([["read", HASH]]);
    await allow("read");
    await ok(w1, "PUT", `${W1}/connection-key`, { publicKey: "A".repeat(43) });
    expect((await one()).state).toBe("connected");
    await ok(w1, "PUT", `${W1}/connection-key`, { publicKey: "B".repeat(43) });
    expect(await one()).toMatchObject({ state: "key_failed", failure: { reason: "bad_seal" } });
    expect((await rules()).body.connections[0].allow).toEqual([]);
    await ok(w1, "PUT", `${W1}/connections/cn-a/status`, { state: "connected" });
    expect((await one()).state).toBe("key_failed");
  });

  it("marks a change whose sealed key is gone as failed and still delivers the others", async () => {
    await connected();
    await create("cn-b", "ch-b");
    await create("cn-c", "ch-c");
    await ok(owner, "DELETE", `${W1}/connections/cn-a`);
    rmSync(join(sealedDir(), "w1.ch-b"));
    const { changes } = await ok(w1, "GET", `${W1}/connection-changes`);
    expect(changes.map((c: any) => [c.kind, c.connectionId])).toEqual([
      ["key", "cn-c"],
      ["disconnect", "cn-a"],
    ]);
    expect(await one("cn-b")).toMatchObject({ state: "key_failed", keyPending: false, failure: { reason: "bad_seal" } });
  });

  it("removes an orphaned sealed file at restart and fails a pending key whose file is gone", async () => {
    await create("cn-a", "ch-a");
    rmSync(join(sealedDir(), "w1.ch-a"));
    writeFileSync(join(sealedDir(), "w1.ch-orphan"), "v1.SEALED-orphan");
    await restart();
    expect(readdirSync(sealedDir())).toEqual([]);
    expect(await one()).toMatchObject({ state: "key_failed", keyPending: false });
  });

  it("keeps every wolf's connections when a stray file lands among the sealed keys", async () => {
    await create("cn-a", "ch-a");
    await ack("ch-a");
    for (const stray of [".x", "x"]) writeFileSync(join(sealedDir(), stray), "stray");
    await retire("w2");
    expect(await one()).toMatchObject({ id: "cn-a", keyPending: false });
    expect(existsSync(join(dir, "connections", "w1", "state.json"))).toBe(true);
  });

  it("refuses an anonymous caller, and another host's machine token on the wolf routes", async () => {
    expect((await call({}, "GET", `${W1}/connections`)).status).toBe(401);
    expect((await call({}, "GET", `${W1}/connection-rules`)).status).toBe(401);
    const otherHost = bearer(mintScopedWorkerToken(dir, "h2"));
    expect((await call(otherHost, "GET", `${W1}/connection-changes`)).status).toBe(403);
    expect((await call(otherHost, "PUT", `${W1}/connection-key`, { publicKey: "B".repeat(43) })).status).toBe(403);
  });

  it("keeps the pack's service blocks through a hub write of the pack", async () => {
    const path = packFile(dir);
    writeFileSync(path, readFileSync(path, "utf8") + "serviceBlocks:\n  - { service: posthog }\n");
    const tag = (await fetch(`${hub.url}/v1/pack`, { headers: owner })).headers.get("etag")!;
    await ok({ ...owner, "If-Match": tag }, "PATCH", "/v1/wolves/w1", { machine: "h2" });
    expect((await call(bearer(mintScopedWorkerToken(dir, "h2")), "GET", `${W1}/connection-rules`)).body.blocks).toEqual([{ service: "posthog" }]);
  });
});

describe("ask-first tools", () => {
  const ask = (tool: string) => call(owner, "PUT", `${W1}/connections/cn-a/rules`, { rules: [{ tool, mode: "ask", hash: HASH }] });
  const askRules = async () => (await ok(w1, "GET", `${W1}/connection-rules?include=ask`)).connections[0];

  it("never lists an ask tool as allowed, and names it only to a reader that asks for ask rules", async () => {
    await connected();
    await publish([
      ["read", HASH],
      ["write", HASH],
    ]);
    await allow("read");
    await allow("write");
    expect((await ask("write")).status).toBe(200);
    expect(await statuses()).toEqual({ read: "allowed", write: "ask" });
    expect((await rules()).body.connections).toEqual([{ id: "cn-a", service: "other", allow: [{ tool: "read", hash: HASH }] }]);
    expect(await askRules()).toMatchObject({ allow: [{ tool: "read", hash: HASH }], ask: [{ tool: "write", hash: HASH }] });
    await restart();
    expect((await askRules()).ask).toEqual([{ tool: "write", hash: HASH }]);
    await allow("write");
    expect(await askRules()).not.toHaveProperty("ask");
  });

  it("treats a changed definition of an ask tool like an allowed one, and forgets the rule on disconnect", async () => {
    await connected();
    await publish([["write", HASH]]);
    expect(
      (await call(owner, "PUT", `${W1}/connections/cn-a/rules`, { rules: [{ tool: "write", mode: "ask", hash: "sha256:ffffffffffffffff" }] })).status,
    ).toBe(409);
    await ask("write");
    await publish([["write", "sha256:ffffffffffffffff"]]);
    expect(await statuses()).toEqual({ write: "changed" });
    await ok(owner, "DELETE", `${W1}/connections/cn-a`);
    const [change] = (await ok(w1, "GET", `${W1}/connection-changes`)).changes;
    await ack(change.changeId);
    await connected("cn-a", "ch-c");
    expect(await askRules()).toEqual({ id: "cn-a", service: "other", allow: [] });
  });
});

describe("service sign-in", () => {
  const AT = `${W1}/connections/cn-s`;
  const later = () => new Date(Date.now() + 600_000).toISOString();
  const offer = (extra: Record<string, unknown> = {}) => ({
    authorizeUrl: "https://login.example.com/authorize?state=s",
    issuer: "https://login.example.com",
    tokenOrigin: "https://login.example.com",
    expiresAt: later(),
    ...extra,
  });
  const createSignIn = (changeId = "ch-1") =>
    ok(owner, "POST", `${W1}/connections`, {
      auth: "oauth",
      id: "cn-s",
      changeId,
      service: "other",
      name: "Acme",
      url: "https://tools.example.com/mcp",
    });
  const start = (changeId: string) => call(owner, "POST", `${AT}/sign-in`, { changeId });
  const finish = (attemptId: string, changeId: string) =>
    call(owner, "POST", `${AT}/sign-in/finish`, { attemptId, changeId, fingerprint, sealed: `v1.PASTED-${changeId}` });
  const changes = async () => (await ok(w1, "GET", `${W1}/connection-changes`)).changes;
  const status = (body: unknown) => ok(w1, "PUT", `${AT}/status`, body);
  const signedIn = async () => {
    await createSignIn();
    await ack("ch-1", { ok: true, signIn: offer() });
    expect((await finish("ch-1", "ch-2")).status).toBe(200);
    await ack("ch-2");
    await publish([["read", HASH]], "cn-s");
    expect((await allow("read", HASH, "cn-s")).status).toBe(200);
  };

  it.each(["sign-out", "a new sign-in"])("voids a waiting ask-first call at %s", async (what) => {
    await signedIn();
    await ok(owner, "PUT", `${AT}/rules`, { rules: [{ tool: "read", mode: "ask", hash: HASH }] });
    const action = {
      wolf: "w1",
      connectionId: "cn-s",
      service: "other" as const,
      origin: "https://tools.example.com",
      tool: "read",
      definitionHash: HASH,
      credentialGeneration: "ch-2",
      argsJson: "{}",
      summary: "Read",
      emailGuests: false,
    };
    const { ask } = await ok(w1, "POST", `${W1}/tool-asks`, { action, digest: definitionHash(toolAskDigestInput(action)) });
    await ok(owner, "POST", `/v1/work/requests/${ask.id}/approve`);
    if (what === "sign-out") await ok(owner, "POST", `${AT}/sign-out`);
    else {
      await ok(owner, "POST", `${AT}/sign-in`, { changeId: "ch-3" });
      await ack("ch-3", { ok: true, signIn: offer() });
      expect((await finish("ch-3", "ch-4")).status).toBe(200);
    }
    const after = (await ok(w1, "GET", `${W1}/tool-asks`)).asks.find((a: any) => a.id === ask.id);
    expect(after).toMatchObject({ state: "void", reason: what === "sign-out" ? "Signed out." : "Signed in again." });
  });

  it("goes from create to connected, holding the sealed pasted address only until the wolf answers", async () => {
    expect((await createSignIn()).connection).toMatchObject({ auth: "oauth", state: "waiting", signInPending: "start", keyPending: false });
    expect(await changes()).toEqual([
      { kind: "sign_in_start", connectionId: "cn-s", changeId: "ch-1", service: "other", url: "https://tools.example.com/mcp" },
    ]);
    const offered = offer();
    await ack("ch-1", { ok: true, signIn: offered });
    expect(await one("cn-s")).toMatchObject({ state: "needs_sign_in", signIn: { ...offered, attemptId: "ch-1" } });
    expect((await finish("ch-1", "ch-2")).body.connection).toMatchObject({ state: "waiting", signInPending: "finish" });
    expect(holding("PASTED")).toEqual(["connections-sealed/w1.ch-2"]);
    expect(await changes()).toMatchObject([{ kind: "sign_in_finish", changeId: "ch-2", attemptId: "ch-1", sealed: "v1.PASTED-ch-2" }]);
    await ack("ch-2");
    expect(holding("PASTED")).toEqual([]);
    const done = await one("cn-s");
    expect(done).toMatchObject({ state: "connected" });
    expect([done.signIn, done.signInPending, done.keyHeader]).toEqual([undefined, undefined, undefined]);
  });

  it("refuses every sign-in write to anyone but the owner, another wolf's reads and acks, and the other kind of connection", async () => {
    await createSignIn();
    await connected("cn-a", "ch-a");
    const store = createTokenStore(dir);
    const guest = store.redeem(store.mintPairingCode({ kind: "console" }).code, "guest", "console");
    for (const who of [w1, w2, bearer(store.issue("machine:h1", "m").token), bearer(guest.token)])
      for (const path of [`${AT}/sign-in`, `${AT}/sign-in/finish`, `${AT}/sign-out`]) expect((await call(who, "POST", path, {})).status, path).toBe(403);
    expect((await call(w2, "GET", `${W1}/connection-changes`)).status).toBe(403);
    expect((await call(w2, "POST", `${W1}/connection-changes/ch-1/ack`, { ok: true, signIn: offer() })).status).toBe(403);
    expect((await call(owner, "PUT", `${AT}/key`, { changeId: "ch-k", fingerprint, sealed: "v1.x" })).status).toBe(409);
    for (const path of ["sign-in", "sign-out"])
      expect((await call(owner, "POST", `${W1}/connections/cn-a/${path}`, path === "sign-in" ? { changeId: "ch-n" } : undefined)).status).toBe(409);
  });

  it("finishes only the current, unexpired attempt, ignores a voided one, and takes each change id once", async () => {
    await createSignIn();
    expect((await finish("ch-1", "ch-2")).status).toBe(409);
    await ack("ch-1", { ok: true, signIn: offer() });
    expect((await finish("ch-1", "ch-2")).status).toBe(200);
    expect((await start("ch-2")).status).toBe(409);
    expect((await start("ch-3")).status).toBe(200);
    expect(holding("PASTED")).toEqual([]);
    await ack("ch-2");
    await ack("ch-1", { ok: true, signIn: offer() });
    expect(await one("cn-s")).toMatchObject({ state: "waiting", signInPending: "start" });
    expect((await finish("ch-1", "ch-4")).status).toBe(409);
    await ack("ch-3", { ok: true, signIn: offer({ expiresAt: "2020-01-01T00:00:00.000Z" }) });
    expect((await one("cn-s")).signIn).toBeUndefined();
    expect((await finish("ch-3", "ch-4")).status).toBe(409);
  });

  it("refuses a sign-in address that is not a plain https one, unless it is on the approved private origin", async () => {
    await createSignIn();
    for (const authorizeUrl of [
      "javascript:alert(1)",
      "https://user:pw@login.example.com/a",
      "http://login.example.com/a",
      `https://login.example.com/${"a".repeat(5000)}`,
    ])
      expect((await call(w1, "POST", `${W1}/connection-changes/ch-1/ack`, { ok: true, signIn: offer({ authorizeUrl }) })).status, authorizeUrl).toBe(400);
    for (const extra of [{ issuer: "http://login.example.com" }, { tokenOrigin: "http://login.example.com" }])
      expect((await call(w1, "POST", `${W1}/connection-changes/ch-1/ack`, { ok: true, signIn: offer(extra) })).status, Object.keys(extra)[0]).toBe(400);
    expect((await one("cn-s")).signIn).toBeUndefined();
    const url = "http://tools.internal.example/mcp";
    await ok(owner, "POST", `${W1}/connections`, {
      auth: "oauth",
      id: "cn-p",
      changeId: "ch-p",
      service: "other",
      name: "P",
      url,
      privateOrigin: "http://tools.internal.example",
    });
    await ack("ch-p", { ok: true, signIn: offer({ authorizeUrl: "http://tools.internal.example/authorize" }) });
    expect((await one("cn-p")).signIn.privateOrigin).toBe("http://tools.internal.example");
  });

  it("keeps the rules and a working connection through a reconnect, even a failed one", async () => {
    await signedIn();
    expect((await start("ch-3")).body.connection.state).toBe("connected");
    await ack("ch-3", { ok: false, reason: "unreachable" });
    expect(await one("cn-s")).toMatchObject({ state: "connected", failure: { reason: "unreachable" } });
    await status({ state: "needs_sign_in", reason: "sign_in_refused" });
    expect(await one("cn-s")).toMatchObject({ state: "needs_sign_in", failure: { reason: "sign_in_refused" } });
    await start("ch-4");
    await ack("ch-4", { ok: true, signIn: offer() });
    await finish("ch-4", "ch-5");
    await ack("ch-5", { ok: false, reason: "wrong_address" });
    expect(await one("cn-s")).toMatchObject({ state: "needs_sign_in", signIn: { attemptId: "ch-4" } });
    await finish("ch-4", "ch-6");
    await ack("ch-6");
    expect((await one("cn-s")).state).toBe("connected");
    expect(await statuses("cn-s")).toEqual({ read: "allowed" });
  });

  it("turns off at once on sign-out, deletes rules and tools, and no late answer or report revives it", async () => {
    await signedIn();
    await start("ch-3");
    await ack("ch-3", { ok: true, signIn: offer() });
    await finish("ch-3", "ch-4");
    expect((await ok(owner, "POST", `${AT}/sign-out`)).connection).toMatchObject({ state: "off", signOutPending: true });
    expect(holding("PASTED")).toEqual([]);
    expect((await ok(owner, "GET", AT)).tools).toEqual([]);
    expect((await ok(w1, "GET", `${W1}/connection-rules`)).connections).toEqual([]);
    await ack("ch-4");
    await status({ state: "connected" });
    await publish([["read", HASH]], "cn-s");
    await ok(w1, "PUT", `${W1}/connection-key`, { publicKey: "B".repeat(43) });
    expect((await ok(owner, "GET", AT)).connection.state).toBe("off");
    const [out] = await changes();
    expect(out).toMatchObject({ kind: "sign_out", connectionId: "cn-s" });
    await ack(out.changeId, { ok: false, reason: "revoke_failed" });
    expect(await one("cn-s")).toMatchObject({ state: "off", failure: { reason: "revoke_failed" } });
    expect((await one("cn-s")).signOutPending).toBeUndefined();
    expect(await changes()).toEqual([]);
  });

  it("still sends a sign-out the wolf has not done when the owner signs in again first", async () => {
    await signedIn();
    await ok(owner, "POST", `${AT}/sign-out`);
    await start("ch-3");
    expect((await changes()).map((c: any) => c.kind)).toEqual(["sign_out", "sign_in_start"]);
  });

  it("removes the sealed pasted address and the row on disconnect", async () => {
    await createSignIn();
    await ack("ch-1", { ok: true, signIn: offer() });
    await finish("ch-1", "ch-2");
    await ok(owner, "DELETE", AT);
    expect(holding("PASTED")).toEqual([]);
    const [gone] = await changes();
    await ack(gone.changeId);
    expect((await ok(owner, "GET", `${W1}/connections`)).connections).toEqual([]);
  });

  it("keeps an attempt across a restart, and needs a new one when the wolf's key changes", async () => {
    await signedIn();
    await start("ch-3");
    await ack("ch-3", { ok: true, signIn: offer() });
    await restart();
    expect((await finish("ch-3", "ch-4")).status).toBe(200);
    await restart();
    expect(await changes()).toMatchObject([{ kind: "sign_in_finish", sealed: "v1.PASTED-ch-4" }]);
    await ok(w1, "PUT", `${W1}/connection-key`, { publicKey: "B".repeat(43) });
    expect(holding("PASTED")).toEqual([]);
    const after = await one("cn-s");
    expect(after).toMatchObject({ state: "needs_sign_in", failure: { reason: "bad_seal" } });
    expect(after.signIn).toBeUndefined();
    expect(await statuses("cn-s")).toEqual({ read: "off" });
  });

  it("deletes a sealed pasted address the wolf never fetched once its attempt is long over", async () => {
    await createSignIn();
    await ack("ch-1", { ok: true, signIn: offer() });
    await finish("ch-1", "ch-2");
    const path = join(dir, "connections", "w1", "state.json");
    const expireAt = async (ms: number) => {
      const state = JSON.parse(readFileSync(path, "utf8"));
      state.connections[0].signIn.expiresAt = new Date(ms).toISOString();
      writeFileSync(path, JSON.stringify(state));
      await restart();
    };
    await expireAt(Date.now() - 1000);
    expect(await changes()).toHaveLength(1);
    await expireAt(Date.now() - 3600_000);
    expect(await changes()).toEqual([]);
    expect(holding("PASTED")).toEqual([]);
    const after = await one("cn-s");
    expect(after).toMatchObject({ state: "needs_sign_in", failure: { reason: "stale_sign_in" } });
    expect(after.signInPending).toBeUndefined();
  });

  it("believes a wolf that says it is connected after the hub gave up on the sign-in", async () => {
    await createSignIn();
    await ack("ch-1", { ok: false, reason: "unreachable" });
    expect(await one("cn-s")).toMatchObject({ state: "needs_sign_in" });
    await status({ state: "connected" });
    expect(await one("cn-s")).toMatchObject({ state: "connected" });
    await ok(owner, "POST", `${AT}/sign-out`);
    await status({ state: "connected" });
    expect(await one("cn-s")).toMatchObject({ state: "off" });
  });

  it("does not believe an old sign-in is connected while it is signed out and a new one is under way", async () => {
    await signedIn();
    await ok(owner, "POST", `${AT}/sign-out`);
    const waiting = (await changes())[0].changeId;
    expect((await start("ch-3")).status).toBe(200);
    await status({ state: "connected" });
    expect(await one("cn-s")).toMatchObject({ state: "waiting", signInPending: "start" });
    await ack("ch-3", { ok: true, signIn: offer() });
    await status({ state: "connected" });
    expect(await one("cn-s")).toMatchObject({ state: "needs_sign_in" });
    await ack(waiting);
  });

  it("ends an attempt within the hour, whatever end the wolf names", async () => {
    await createSignIn();
    await ack("ch-1", { ok: true, signIn: offer({ expiresAt: "2999-01-01T00:00:00.000Z" }) });
    expect(Date.parse((await one("cn-s")).signIn.expiresAt)).toBeLessThanOrEqual(Date.now() + 3600_000);
  });

  it("refuses a status that belongs to the other kind of connection", async () => {
    await createSignIn();
    await connected("cn-a", "ch-a");
    const put = async (id: string, state: string) => (await call(w1, "PUT", `${W1}/connections/${id}/status`, { state, reason: "unreachable" })).status;
    expect([await put("cn-a", "needs_sign_in"), await put("cn-s", "key_failed")]).toEqual([400, 400]);
  });

  it("reads a connection stored before sign-ins as a key connection", async () => {
    await connected();
    const path = join(dir, "connections", "w1", "state.json");
    const state = JSON.parse(readFileSync(path, "utf8"));
    delete state.connections[0].auth;
    writeFileSync(path, JSON.stringify(state));
    await restart();
    expect(await one()).toMatchObject({ auth: "key", state: "connected" });
  });
});

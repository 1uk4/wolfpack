/** Owner-only hub routes: key ack, domain writes and approval decisions need an owner device, not any valid console token. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTokenStore } from "../services/auth/auth.js";
import { createHubServer, type HubServer } from "../server.js";
import { seedTokens, workerTokenFor } from "../testing/tokens.js";
import { writePack } from "../ports/pack-file.js";
import { loadOrCreateSigningKey } from "../adapters/signing-key.js";
import type { PackFile } from "@wolfpack/protocol";

const BASE_PACK: PackFile = {
  version: 1,
  revision: 0,
  pack: { id: "demo", name: "demo", owner: "owner" },
  devices: [],
  machines: { acme: { roles: ["worker"], channel: "stable" } },
  keys: {},
  plugins: {},
  channels: {},
  workspaces: {},
  wolves: {},
};

let dir = "";
let hub: HubServer;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "hubd-ogate-"));
  seedTokens(dir, ["hA"]);
  const k = loadOrCreateSigningKey(dir);
  await writePack(dir, { ...BASE_PACK, signing: { alg: "ed25519", publicKey: k.publicKeyPem, kid: k.kid } }, { expectRevision: 0 });
  hub = await createHubServer({ dataDir: dir, port: 0, authPollMs: 30 });
});
afterEach(async () => {
  await hub.close();
  rmSync(dir, { recursive: true, force: true });
});

function consoleToken(owner: boolean) {
  const s = createTokenStore(dir);
  const r = s.redeem(s.mintPairingCode({ kind: "console" }).code, owner ? "boss" : "guest", "console");
  if (owner) s.setOwner(r.tokenId, true);
  return r;
}
function browserToken(owner: boolean) {
  const s = createTokenStore(dir);
  const r = s.redeem(s.mintPairingCode({ kind: "browser" }).code, owner ? "phone" : "visitor", "browser");
  if (owner) s.setOwner(r.tokenId, true);
  return r;
}
const call = (token: string, method: string, path: string, body?: unknown) =>
  fetch(hub.url + path, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const OWNER_ONLY = "only an owner device can do this";
const OWNER_SCOPE = "a device-scoped token cannot do this"; // the scope gate (scope-policy OWNER) answers first on the workspace routes
const WRITES: [string, string, unknown, string?][] = [
  ["POST", "/v1/machines/box/key/ack", { fingerprint: "x" }],
  ["POST", "/v1/machines/box/commands", { kind: "wolves.restart" }],
  ["POST", "/v1/workspaces", { name: "gated" }, OWNER_SCOPE],
  ["PATCH", "/v1/workspaces/gated", { settings: {} }, OWNER_SCOPE],
  ["DELETE", "/v1/workspaces/gated", undefined, OWNER_SCOPE],
  ["POST", "/v1/work/requests/nope/approve", undefined],
  ["POST", "/v1/work/requests/nope/reject", undefined],
  ["POST", "/v1/work/requests/decide", { decisions: [{ id: "nope", action: "approve" }] }],
];

const addMachine = async (token: string, name: string) => {
  const tag = (await call(token, "GET", "/v1/pack")).headers.get("etag")!;
  return fetch(hub.url + "/v1/machines", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "If-Match": tag },
    body: JSON.stringify({ name }),
  });
};
const machineNames = async (token: string) =>
  ((await (await call(token, "GET", "/v1/machines")).json()) as { machines: { name: string }[] }).machines.map((m) => m.name);

describe("owner-only routes", () => {
  it("a non-owner console token gets 403 'only an owner device can do this' on key ack, domain writes, approve and reject", async () => {
    const guest = consoleToken(false);
    for (const [m, p, b, message = OWNER_ONLY] of WRITES) {
      const r = await call(guest.token, m, p, b);
      expect(r.status, `${m} ${p}`).toBe(403);
      expect(await r.json(), `${m} ${p}`).toMatchObject({ error: { code: "forbidden", message } });
    }
  });

  it("an owner token passes the gate (reaches the route's own answer), and domain listing stays open to any device", async () => {
    const boss = consoleToken(true);
    const guest = consoleToken(false);
    expect((await call(boss.token, "POST", "/v1/workspaces", { name: "gated" })).status).toBe(201);
    expect((await call(boss.token, "POST", "/v1/machines/box/key/ack", { fingerprint: "x" })).status).toBe(404);
    expect((await call(boss.token, "POST", "/v1/work/requests/nope/approve")).status).toBe(404);
    expect((await call(guest.token, "GET", "/v1/workspaces")).status).toBe(200);
  });

  it("a worker token is still refused on approve (request_forbidden)", async () => {
    const r = await call("test-worker-token-hA", "POST", "/v1/work/requests/nope/approve");
    expect(r.status).toBe(403);
    expect(((await r.json()) as { error: { code: string } }).error.details.reason).toBe("request_forbidden");
  });

  it("an owner browser token can add a machine, and the machine shows in the list", async () => {
    const phone = browserToken(true);
    expect((await addMachine(phone.token, "laptop")).status).toBe(201);
    expect(await machineNames(phone.token)).toContain("laptop");
  });

  it("a non-owner browser token is refused a pack write with the hub's message, and nothing is added", async () => {
    const visitor = browserToken(false);
    const owner = browserToken(true);
    const r = await addMachine(visitor.token, "intruder");
    expect(r.status).toBe(403);
    expect(await r.json()).toMatchObject({ error: { code: "forbidden" } });
    expect(await machineNames(owner.token)).not.toContain("intruder");
  });

  it("a worker token is refused a pack write", async () => {
    expect((await addMachine("test-worker-token-hA", "rogue")).status).toBe(403);
  });

  it("a revoked owner browser token is refused a pack write", async () => {
    const phone = browserToken(true);
    createTokenStore(dir).revoke(phone.tokenId);
    expect((await addMachine(phone.token, "late")).status).toBe(401);
    const owner = browserToken(true);
    expect(await machineNames(owner.token)).not.toContain("late");
  });
});

// Owner-only writes the hub relays to a wolf host.
const RELAY_WRITES: [string, string, unknown?][] = [
  ["PUT", "/v1/wolves/ranger/skills/notes", { text: "t" }],
  ["DELETE", "/v1/wolves/ranger/skills/notes"],
  ["PUT", "/v1/wolves/ranger/prompts/notes", { text: "t" }],
  ["DELETE", "/v1/wolves/ranger/prompts/notes"],
  ["PUT", "/v1/wolves/ranger/settings", { set: {} }],
  ["POST", "/v1/wolves/ranger/settings/reveal", { source: "env", name: "X" }],
  ["POST", "/v1/wolves/ranger/settings/restart", {}],
  ["PATCH", "/v1/wolves/ranger/memory/settings", { observe: false }],
  ["PUT", "/v1/keys/anthropic", { uses: {} }],
  ["DELETE", "/v1/keys/anthropic"],
  ["POST", "/v1/wolves/ranger/work/work-alpha-1234567/graduate/preview", {}],
  ["POST", "/v1/wolves/ranger/work/work-alpha-1234567/graduate/confirm", { token: "t" }],
  ["POST", "/v1/wolves/ranger/work/graduation/promote", { workId: "work-alpha-1234567" }],
  ["POST", "/v1/wolves/ranger/work/observations/flush", { workId: "work-alpha-1234567" }],
  ["PUT", "/v1/wolves/ranger/drain", { id: "u1", hold: "all", leaseSeconds: 60 }],
  ["DELETE", "/v1/wolves/ranger/drain"],
];
// Owner-only writes the hub answers itself. The ids do not exist and no If-Match is sent, so an allowed call changes nothing.
const HUB_WRITES: [string, string, unknown, number][] = [
  ["PUT", "/v1/pack", {}, 400],
  ["PATCH", "/v1/pack", {}, 400],
  ["POST", "/v1/machines", {}, 400],
  ["PATCH", "/v1/machines/nope", {}, 428],
  ["DELETE", "/v1/machines/nope", undefined, 428],
  ["POST", "/v1/wolves", {}, 400],
  ["PATCH", "/v1/wolves/nope", {}, 428],
  ["DELETE", "/v1/wolves/nope", undefined, 428],
  ["POST", "/v1/wolves/nope/retire", {}, 428],
  ["POST", "/v1/kb/entries/retire", {}, 400],
  ["POST", "/v1/hub/maintenance/kb-retire", {}, 400],
  ["POST", "/v1/hub/maintenance/rebuild", {}, 400],
];

describe("owner-only writes by token kind", () => {
  it("refuses wolf, machine and non-owner device tokens a relayed wolf write, and lets the owner reach the wolf host", async () => {
    const store = createTokenStore(dir);
    const others = {
      "wolf-scoped token (the target wolf's own)": store.issue("wolf:ranger@acme", "wolf").token,
      "machine-scoped token": store.issue("machine:acme", "machine").token,
      "scope-less worker token": workerTokenFor("hA"),
      "non-owner browser token": browserToken(false).token,
      "non-owner console token": consoleToken(false).token,
    };
    const boss = consoleToken(true);
    for (const [method, path, body] of RELAY_WRITES) {
      for (const [kind, token] of Object.entries(others)) expect.soft((await call(token, method, path, body)).status, `${kind} ${method} ${path}`).toBe(403);
      // No such wolf in this pack: the 404 comes from the relay, past the owner check.
      expect((await call(boss.token, method, path, body)).status, `${method} ${path}`).toBe(404);
    }
  });

  it("a console token without the owner flag cannot add a machine", async () => {
    expect((await addMachine(consoleToken(false).token, "intruder")).status).toBe(403);
    expect(await machineNames(consoleToken(true).token)).not.toContain("intruder");
  });

  it("refuses a demoted device every owner write, though its token was issued with the owner scope", async () => {
    const store = createTokenStore(dir);
    const boss = store.issue("owner", "boss");
    // 404 for a relayed write: no such wolf in this pack, so the relay was reached.
    const writes: [string, string, unknown, number][] = [
      ...RELAY_WRITES.map(([method, path, body]): [string, string, unknown, number] => [method, path, body, 404]),
      ...HUB_WRITES,
    ];
    const tokens = [
      ["opaque", boss.token],
      ["signed", boss.signedToken],
    ] as const;
    for (const [method, path, body, asOwner] of writes)
      for (const [kind, token] of tokens) expect.soft((await call(token, method, path, body)).status, `${kind} ${method} ${path}`).toBe(asOwner);
    store.setOwner(boss.tokenId, false);
    for (const [method, path, body] of writes)
      for (const [kind, token] of tokens) expect.soft((await call(token, method, path, body)).status, `${kind} ${method} ${path}`).toBe(403);
  });
});

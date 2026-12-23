/** Owner-only hub routes: key ack, domain writes and approval decisions need an owner device, not any valid console token. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTokenStore } from "../services/auth/auth.js";
import { createHubServer, type HubServer } from "../server.js";
import { seedTokens } from "../testing/tokens.js";

let dir = "";
let hub: HubServer;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "hubd-ogate-"));
  seedTokens(dir, ["hA"]);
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

  it("pack writes accept an owner browser token, and still refuse a non-owner browser token and a worker token", async () => {
    const phone = browserToken(true);
    const visitor = browserToken(false);
    const patch = { patch: {} };
    expect((await call(phone.token, "PATCH", "/v1/pack", patch)).status).not.toBe(403);
    for (const token of [visitor.token, "test-worker-token-hA"]) {
      const r = await call(token, "PATCH", "/v1/pack", patch);
      expect(r.status).toBe(403);
    }
  });
});

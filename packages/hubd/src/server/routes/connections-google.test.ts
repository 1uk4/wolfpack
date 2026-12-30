import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateMachineKeyPair, googleClientSealContext, unseal } from "@wolfpack/client/runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHubServer, type HubServer } from "../../server.js";
import { createTokenStore } from "../../services/auth/auth.js";
import { requireRouteScope } from "../../services/auth/scope-policy.js";
import { bearer, standardCast } from "../../testing/tokens.js";

const URL_GOOGLE = "https://www.googleapis.com/?gmail=draft&calendar=move";
const ID = "123456-example.apps.googleusercontent.com";
const SECRET = "example-client-secret-0001";
const W1 = "/v1/wolves/w1";

let dir = "";
let hub: HubServer;
let owner: Record<string, string>;
let w1: Record<string, string>;
let w2: Record<string, string>;
let privateKey: Uint8Array;
let fingerprint = "";
const logged: unknown[] = [];

beforeEach(async () => {
  logged.length = 0;
  for (const level of ["log", "info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((...args) => void logged.push(args));
  dir = mkdtempSync(join(tmpdir(), "hubd-google-"));
  hub = await createHubServer({ dataDir: dir, port: 0 });
  ({ operator: owner, wolf: w1, wolf2: w2 } = await standardCast(hub));
  const pair = await generateMachineKeyPair();
  privateKey = pair.privateKeyPkcs8;
  fingerprint = (await ok(w1, "PUT", `${W1}/connection-key`, { publicKey: pair.publicKey })).fingerprint;
});
afterEach(async () => {
  vi.restoreAllMocks();
  await hub.close();
  rmSync(dir, { recursive: true, force: true });
});

async function call(who: Record<string, string>, method: string, path: string, body?: unknown) {
  const res = await fetch(hub.url + path, {
    method,
    headers: { ...who, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, cache: res.headers.get("cache-control"), body: JSON.parse(text) as any };
}
async function ok(who: Record<string, string>, method: string, path: string, body?: unknown) {
  const r = await call(who, method, path, body);
  expect(r.status, `${method} ${path} ${r.text}`).toBe(200);
  return r.body;
}
const saveClient = () => ok(owner, "PUT", "/v1/google-client", { clientId: ID, clientSecret: SECRET });
const createGoogle = () =>
  ok(owner, "POST", `${W1}/connections`, { id: "cn-g", changeId: "ch-1", auth: "oauth", service: "google", name: "Google", url: URL_GOOGLE });
const changes = (query = "?google=1") => call(w1, "GET", `${W1}/connection-changes${query}`);
const ack = (changeId: string, body: unknown = { ok: true }) => ok(w1, "POST", `${W1}/connection-changes/${changeId}/ack`, body);

function files(at = dir, out: Record<string, string> = {}): Record<string, string> {
  for (const e of readdirSync(at, { withFileTypes: true })) {
    const p = join(at, e.name);
    if (e.isDirectory()) files(p, out);
    else if (e.isFile()) out[p.slice(dir.length + 1)] = readFileSync(p, "utf8");
  }
  return out;
}

describe("Google through the hub", () => {
  it("lets only the owner read, save and remove the Google client, and no gate token change it", async () => {
    const store = createTokenStore(dir);
    const guest = store.redeem(store.mintPairingCode({ kind: "console" }).code, "guest", "console");
    const others = [w1, bearer(store.issue("machine:h1", "m").token), bearer(guest.token)];
    for (const method of ["GET", "PUT", "DELETE"]) {
      for (const who of others) expect((await call(who, method, "/v1/google-client", method === "PUT" ? {} : undefined)).status, method).toBe(403);
    }
    expect((await saveClient()).set).toBe(true);
    expect(await ok(owner, "GET", "/v1/google-client")).toEqual({ set: true, clientId: ID });
    expect(await ok(owner, "DELETE", "/v1/google-client")).toEqual({ set: false });
    const gate = { scope: { kind: "owner" as const }, gate: true };
    for (const name of ["hubPutGoogleClient", "hubDeleteGoogleClient"]) expect(() => requireRouteScope(gate, name), name).toThrow("gate token");
    expect(() => requireRouteScope(gate, "hubGetGoogleClient")).not.toThrow();
  });

  it("hands the wolf its client sealed to its own key, and keeps the secret nowhere else", async () => {
    await saveClient();
    const seen = [(await createGoogle()).connection];
    expect((await call(w2, "GET", `${W1}/connection-changes?google=1`)).status).toBe(403);
    expect((await call(owner, "GET", `${W1}/connection-changes?google=1`)).status).toBe(403);
    const served = await changes();
    expect(served.cache).toBe("no-store");
    expect(served.text).not.toContain(SECRET);
    const [start] = served.body.changes;
    const context = googleClientSealContext({ wolf: "w1", changeId: "ch-1", connectionId: "cn-g", url: URL_GOOGLE });
    expect(JSON.parse((await unseal(privateKey, start.client, context)).key)).toEqual({ id: ID, secret: SECRET });
    const offer = { authorizeUrl: "https://accounts.google.com/a", issuer: "https://accounts.google.com", tokenOrigin: "https://oauth2.googleapis.com" };
    await ack("ch-1", { ok: true, signIn: { ...offer, expiresAt: new Date(Date.now() + 600_000).toISOString() } });
    await ok(owner, "POST", `${W1}/connections/cn-g/sign-in/finish`, { attemptId: "ch-1", changeId: "ch-2", fingerprint, sealed: "v1.PASTED" });
    const finish = (await changes()).body.changes[0];
    expect(finish).toMatchObject({ kind: "sign_in_finish", othersUseGoogle: false });
    expect(finish.client).toBeUndefined();
    await ack("ch-2");
    seen.push(await ok(owner, "GET", `${W1}/connections`), await ok(owner, "GET", `${W1}/connections/cn-g`), await ok(owner, "GET", "/v1/google-client"));
    const onDisk = Object.entries(files());
    expect(onDisk.filter(([, v]) => v.includes(SECRET)).map(([p]) => p)).toEqual(["google-client/client.json"]);
    expect(onDisk.filter(([, v]) => v.includes(start.client)).map(([p]) => p)).toEqual([]);
    expect(JSON.stringify([seen, logged])).not.toContain(SECRET);
    expect(JSON.stringify([seen, logged])).not.toContain(start.client);
  });

  it("takes no sign-in page for Google but Google's own", async () => {
    await createGoogle();
    const expiresAt = new Date(Date.now() + 600_000).toISOString();
    for (const authorizeUrl of [
      "https://accounts.google.com.example.com/a",
      "https://example.com/a",
      "http://accounts.google.com/a",
      "https://accounts.google.com:8443/a",
      "https://someone@accounts.google.com/a",
      "https://:word@accounts.google.com/a",
    ]) {
      const signIn = { authorizeUrl, issuer: "https://accounts.google.com", tokenOrigin: "https://oauth2.googleapis.com", expiresAt };
      expect((await call(w1, "POST", `${W1}/connection-changes/ch-1/ack`, { ok: true, signIn })).status, authorizeUrl).toBe(400);
    }
    expect((await ok(owner, "GET", `${W1}/connections/cn-g`)).connection.signIn).toBeUndefined();
  });

  it("leaves the client out when none is saved", async () => {
    await createGoogle();
    const [start] = (await changes()).body.changes;
    expect(start).toMatchObject({ kind: "sign_in_start", connectionId: "cn-g" });
    expect(start.client).toBeUndefined();
  });

  it("shows a wolfd that does not ask for Google neither the change nor the rules", async () => {
    await createGoogle();
    expect((await changes("")).body.changes).toEqual([]);
    expect((await ok(w1, "GET", `${W1}/connection-rules`)).connections).toEqual([]);
    expect((await ok(w1, "GET", `${W1}/connection-rules?google=1`)).connections).toEqual([{ id: "cn-g", service: "google", allow: [] }]);
  });

  it("revokes for every wolf when the owner's disconnect asks to", async () => {
    await createGoogle();
    await ok(w2, "PUT", "/v1/wolves/w2/connection-key", { publicKey: "C".repeat(43) });
    await ok(owner, "POST", "/v1/wolves/w2/connections", {
      id: "cn-g",
      changeId: "ch-9",
      auth: "oauth",
      service: "google",
      name: "Google",
      url: URL_GOOGLE,
    });
    await ok(owner, "DELETE", `${W1}/connections/cn-g?revokeAll=1`);
    await ok(owner, "DELETE", "/v1/wolves/w2/connections/cn-g");
    expect((await changes()).body.changes).toMatchObject([{ kind: "disconnect", revoke: true }]);
    expect((await ok(w2, "GET", "/v1/wolves/w2/connection-changes?google=1")).changes).toMatchObject([{ kind: "disconnect", revoke: false }]);
  });
});

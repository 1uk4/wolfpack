import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHubServer, type HubServer } from "../../server.js";
import { createTokenStore } from "../../services/auth/auth.js";
import { exportHub } from "../../services/export/export.js";
import { createGoogleClientStore, type GoogleClientStore } from "../../services/connections/google-client-store.js";
import { bearer, mintOperatorToken, mintScopedWorkerToken, mintWorkerToken } from "../../testing/tokens.js";
import type { HubCtx } from "../context.js";
import { HubError, v1Error } from "../errors.js";
import { createGates } from "../gates.js";
import { readJson, send } from "../http.js";
import { createHubGoogleClientRoutes } from "./google-client.js";

const ID = "123456-example.apps.googleusercontent.com";
const SECRET = "example-client-secret-0001";
const CLIENT = { clientId: ID, clientSecret: SECRET };

let dir = "";
let out = "";
let hub: HubServer;
let server: Server;
let store: GoogleClientStore;
let owner: Record<string, string>;
let url = "";
const logged: unknown[] = [];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "hubd-gclient-"));
  out = mkdtempSync(join(tmpdir(), "hubd-gclient-out-"));
  hub = await createHubServer({ dataDir: dir, port: 0 });
  owner = bearer(mintOperatorToken(dir));
  store = createGoogleClientStore(dir);
  const routes = createHubGoogleClientRoutes(store);
  const tokens = createTokenStore(dir);
  const gates = createGates({ tokens, dataDir: dir } as Parameters<typeof createGates>[0]);
  const ctx = { gates, readBody: (req) => readJson(req, { maxBytes: 4096, timeoutMs: 1000 }) } as HubCtx;
  server = createServer(async (req, res) => {
    const name = { GET: "hubGetGoogleClient", PUT: "hubPutGoogleClient", DELETE: "hubDeleteGoogleClient" }[req.method as "GET"];
    try {
      const identity = hub.authenticate(req);
      await routes[name as keyof typeof routes](ctx, { req, res, identity } as Parameters<(typeof routes)["hubGetGoogleClient"]>[1]);
    } catch (e) {
      const { status, body } = e instanceof HubError ? v1Error(e.code, e.message) : v1Error("engine_error", String(e));
      send(res, status, body);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  logged.length = 0;
  for (const level of ["log", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((...args) => void logged.push(args));
});
afterEach(async () => {
  vi.restoreAllMocks();
  server.close();
  await hub.close();
  rmSync(dir, { recursive: true, force: true });
  rmSync(out, { recursive: true, force: true });
});

async function call(method: string, body?: unknown, who = owner) {
  const res = await fetch(url, { method, headers: who, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) });
  const text = await res.text();
  expect(text).not.toContain(SECRET);
  return { status: res.status, body: JSON.parse(text) as any };
}
const file = () => join(dir, "google-client", "client.json");

describe("the hub's Google client", () => {
  it("is saved, replaced and removed, showing only the Client ID", async () => {
    expect(await call("GET")).toEqual({ status: 200, body: { set: false } });
    expect(await call("PUT", CLIENT)).toEqual({ status: 200, body: { set: true, clientId: ID } });
    const other = { clientId: "9-other.apps.googleusercontent.com", clientSecret: "example-client-secret-0002" };
    await call("PUT", other);
    expect((await call("GET")).body).toEqual({ set: true, clientId: other.clientId });
    expect(store.withSecret()).toEqual(other);
    expect(await call("DELETE")).toEqual({ status: 200, body: { set: false } });
    expect((await call("GET")).body).toEqual({ set: false });
    expect(store.withSecret()).toBeUndefined();
    expect((await call("DELETE")).status).toBe(200);
  });

  it("refuses every route to a wolf's credentials and to a device that is not the owner's", async () => {
    await call("PUT", CLIENT);
    const tokens = createTokenStore(dir);
    const guest = tokens.redeem(tokens.mintPairingCode({ kind: "console" }).code, "guest", "console").token;
    const others = [bearer(mintWorkerToken(dir, "h1")), bearer(mintScopedWorkerToken(dir, "h2")), bearer(guest), {}];
    for (const who of others) {
      for (const [method, body] of [["GET"], ["PUT", { ...CLIENT, clientSecret: "example-client-secret-0003" }], ["DELETE"]] as const) {
        expect((await call(method, body, who)).status, method).toBe(403);
      }
    }
    expect(store.withSecret()).toEqual(CLIENT);
  });

  it("refuses a malformed, oversized or multi-line client without repeating it", async () => {
    for (const body of [
      {},
      { clientId: ID },
      { ...CLIENT, extra: SECRET },
      { ...CLIENT, [SECRET]: 1 },
      { ...CLIENT, clientId: "not-a-google-id" },
      { ...CLIENT, clientId: `${"a".repeat(200)}.apps.googleusercontent.com` },
      { ...CLIENT, clientId: `${ID}\n` },
      { ...CLIENT, clientSecret: "short" },
      { ...CLIENT, clientSecret: `${SECRET}\n` },
      { ...CLIENT, clientSecret: `${SECRET}\r\nx` },
      { ...CLIENT, clientSecret: `${SECRET} x` },
      { ...CLIENT, clientSecret: SECRET.repeat(20) },
      `{"clientSecret": "${SECRET}`,
    ]) {
      expect((await call("PUT", body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(store.withSecret()).toBeUndefined();
    expect(JSON.stringify(logged)).not.toContain(SECRET);
  });

  it("keeps the secret in a file only the hub user can read, ignored by git", async () => {
    await call("PUT", CLIENT);
    expect(statSync(file()).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, "google-client")).mode & 0o777).toBe(0o700);
    expect(readdirSync(join(dir, "google-client")).sort()).toEqual([".gitignore", "client.json"]);
    expect(readFileSync(join(dir, "google-client", ".gitignore"), "utf8")).toBe("*\n");
  });

  it.each([`{"clientId":"${ID}","clientSecret":"${SECRET}"`, `{"clientSecret":"${SECRET}"}`, ""])(
    "reports a damaged file instead of reading it as empty: %s",
    async (damaged) => {
      await call("PUT", CLIENT);
      writeFileSync(file(), damaged);
      const answer = await call("GET");
      expect(answer.status).toBe(502);
      expect(answer.body.error.message).toContain("unreadable");
      expect(() => store.withSecret()).toThrow("unreadable");
      expect(JSON.stringify(logged)).not.toContain(SECRET);
      expect((await call("PUT", CLIENT)).status).toBe(200);
      expect(store.withSecret()).toEqual(CLIENT);
    },
  );

  it("is left out of a hub export", async () => {
    await call("PUT", CLIENT);
    await hub.close();
    const archive = join(out, "hub.tar");
    const { skipped } = exportHub({ dataDir: dir, out: archive });
    hub = await createHubServer({ dataDir: dir, port: 0 });
    expect(skipped).toContain("google-client");
    expect(readFileSync(archive, "latin1")).not.toContain(SECRET);
  });
});

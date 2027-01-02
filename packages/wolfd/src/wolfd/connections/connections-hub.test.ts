import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectionSealContext, keyFingerprint, seal as sealKey } from "@wolfpack/client/runtime";
import { createHubServer, createTokenStore } from "@wolfpack/hubd";
import { afterEach, expect, it } from "vitest";
import { connectionsHub, seal } from "../adapters/connections.js";
import { fakeService } from "./__fixtures__/service.js";
import { testOptions } from "./__fixtures__/options.js";
import { createConnections } from "@wolfpack/connections";

const KEY = "round-trip-key-0123456789";
const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "wolfd-conn-hub-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const textUnder = (dir: string): string =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => readFileSync(join(e.parentPath, e.name), "utf8"))
    .join("\n");

it("carries a key sealed in the browser through the real hub to the wolf, then removes it on disconnect", async () => {
  const hubDir = tempDir();
  const den = tempDir();
  const hub = await createHubServer({ dataDir: hubDir, port: 0 });
  cleanup.push(() => hub.close());
  const service = await fakeService();
  cleanup.push(service.close);

  const tokens = createTokenStore(hubDir);
  const device = tokens.redeem(tokens.mintPairingCode({ kind: "console" }).code, "browser", "console");
  tokens.setOwner(device.tokenId, true);
  const call = async (method: string, path: string, body?: unknown) => {
    const etag = (await fetch(`${hub.url}/v1/pack`, { headers: { authorization: `Bearer ${device.token}` } })).headers.get("etag");
    const res = await fetch(hub.url + path, {
      method,
      headers: { authorization: `Bearer ${device.token}`, "content-type": "application/json", ...(etag ? { "if-match": etag } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const answer = (await res.json()) as any;
    expect(res.ok, `${method} ${path} ${JSON.stringify(answer)}`).toBe(true);
    return answer;
  };
  await call("POST", "/v1/workspaces", { name: "wolfpack" });
  await call("POST", "/v1/machines", { name: "h1" });
  await call("POST", "/v1/wolves", { name: "w1", machine: "h1", roles: { wolfpack: "contributor" } });
  const worker = tokens.redeem(tokens.mintPairingCode({ kind: "worker", hostId: "h1" }).code, "h1", "worker", "h1").token;

  const wolf = createConnections(
    testOptions({
      den,
      wolf: "w1",
      hub: connectionsHub({ url: hub.url, token: worker }, "w1"),
      seal,
      log: () => {},
      connect: service.connect,
    }),
  );
  await wolf.sync();

  const { wolfKey } = await call("GET", "/v1/wolves/w1/connections");
  expect(wolfKey.fingerprint).toBe(await keyFingerprint(wolfKey.publicKey));
  const change = { connectionId: "cn-a", changeId: "ch-1", url: service.url, keyHeader: "Authorization", privateOrigin: service.origin };
  const sealed = await sealKey(wolfKey.publicKey, { ...connectionSealContext({ ...change, wolf: "w1" }), key: KEY, issuedAt: Date.now() });
  const { connectionId: id, ...rest } = change;
  await call("POST", "/v1/wolves/w1/connections", { id, ...rest, service: "other", name: "Acme", fingerprint: wolfKey.fingerprint, sealed });
  expect(textUnder(hubDir)).toContain(sealed);
  await wolf.sync();

  const detail = await call("GET", "/v1/wolves/w1/connections/cn-a");
  expect(detail.connection.state).toBe("connected");
  expect(detail.tools.map((t: { name: string }) => t.name)).toEqual(["read"]);
  expect(textUnder(hubDir)).not.toContain(sealed);
  expect(textUnder(hubDir)).not.toContain(KEY);

  await call("DELETE", "/v1/wolves/w1/connections/cn-a");
  await wolf.sync();
  expect((await call("GET", "/v1/wolves/w1/connections")).connections).toEqual([]);
  expect(textUnder(den)).not.toContain(KEY);
});

it("reads the rules of its Google connection from the real hub", async () => {
  const hubDir = tempDir();
  const hub = await createHubServer({ dataDir: hubDir, port: 0 });
  cleanup.push(() => hub.close());
  const tokens = createTokenStore(hubDir);
  const device = tokens.redeem(tokens.mintPairingCode({ kind: "console" }).code, "browser", "console");
  tokens.setOwner(device.tokenId, true);
  const post = async (path: string, body: unknown) => {
    const etag = (await fetch(`${hub.url}/v1/pack`, { headers: { authorization: `Bearer ${device.token}` } })).headers.get("etag");
    const res = await fetch(hub.url + path, {
      method: "POST",
      headers: { authorization: `Bearer ${device.token}`, "content-type": "application/json", ...(etag ? { "if-match": etag } : {}) },
      body: JSON.stringify(body),
    });
    expect(res.ok, `${path} ${await res.text()}`).toBe(true);
  };
  await post("/v1/workspaces", { name: "wolfpack" });
  await post("/v1/machines", { name: "h1" });
  await post("/v1/wolves", { name: "w1", machine: "h1", roles: { wolfpack: "contributor" } });
  const worker = tokens.redeem(tokens.mintPairingCode({ kind: "worker", hostId: "h1" }).code, "h1", "worker", "h1").token;
  const url = "https://www.googleapis.com/?gmail=read&calendar=off";
  await post("/v1/wolves/w1/connections", { id: "cn-g", changeId: "ch-1", auth: "oauth", service: "google", name: "Google", url });

  const { connections } = await connectionsHub({ url: hub.url, token: worker }, "w1").rules();

  expect(connections).toEqual([{ id: "cn-g", service: "google", allow: [] }]);
});

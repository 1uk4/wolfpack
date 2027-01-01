// wolfpack-test: no-cache
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createDenStore, createSignInStore } from "@wolfpack/connections";
import { tokenKeeperOn } from "../../../gateway/dist/oauth/renewal.js";
import { seal } from "./adapters/connections.js";
import { fakeHub } from "./connections/__fixtures__/hub.js";
import { denFolder } from "./connections/den-folder.js";

const BIN = fileURLToPath(new URL("../../dist/bin/wolfd.js", import.meta.url));
let cleanUp: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const step of cleanUp.splice(0).reverse()) await step();
});

const PRELOAD = `
import dns from "node:dns/promises";
import net from "node:net";
import { syncBuiltinESMExports } from "node:module";
const lookup = dns.lookup;
dns.lookup = async (name, options) => (name === "svc.test" ? [{ address: "10.0.0.5", family: 4 }] : lookup(name, options));
syncBuiltinESMExports();
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  for (const a of [args[0], args[0]?.[0]]) if (a?.host === "10.0.0.5") a.host = "127.0.0.1";
  return connect.apply(this, args);
};
process.uptime = () => 3600;
`;

async function tokenService() {
  let current = "refresh-1";
  let release = () => {};
  let asked = () => {};
  const held = new Promise<void>((done) => (release = done));
  const sent = new Promise<void>((done) => (asked = done));
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (req.url !== "/token") return void res.writeHead(404).end();
    if (new URLSearchParams(body).get("refresh_token") !== current) return void res.writeHead(400).end(JSON.stringify({ error: "invalid_grant" }));
    current = "refresh-2";
    asked();
    await held;
    res.end(JSON.stringify({ token_type: "Bearer", access_token: "access-2", refresh_token: current, expires_in: 3600 }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  cleanUp.push(async () => {
    server.closeAllConnections();
    server.close();
  });
  return { origin: `http://svc.test:${(server.address() as { port: number }).port}`, sent, release };
}

async function boot() {
  const service = await tokenService();
  const hub = await fakeHub();
  hub.rules = [{ id: "cn-a", service: "other", allow: [] }];
  const root = mkdtempSync(join(tmpdir(), "wolfd-renewal-"));
  cleanUp.push(() => hub.close());
  cleanUp.push(async () => rmSync(root, { recursive: true, force: true }));
  const den = join(root, "den");
  mkdirSync(den);
  mkdirSync(join(root, "work"));
  const tier = { model: "claude-haiku-5-5", modelSource: "default", provider: "anthropic", piModel: "anthropic/claude-haiku-5-5" };
  writeFileSync(
    join(root, "models.json"),
    JSON.stringify({
      location: "local",
      transport: "api",
      transportSource: "default",
      tiers: { main: tier, smart: tier, fast: tier },
      steps: {},
      warnings: [],
    }),
  );
  writeFileSync(join(root, "wolf.yaml"), `name: w1\nden: ${den}\ncwd: ${join(root, "work")}\n`);
  writeFileSync(join(root, "preload.mjs"), PRELOAD);
  const records = createDenStore(denFolder(den));
  records.open(expect.unreachable);
  await records.keyPair(seal);
  records.writeMarks({ "cn-a": {} });
  records.save(
    { id: "cn-a", auth: "oauth", changeId: "ch-1", attemptId: "ch-0", url: `${service.origin}/mcp`, privateOrigin: service.origin },
    expect.unreachable,
  );
  const store = createSignInStore(denFolder(den));
  const session = {
    issuer: service.origin,
    tokenEndpoint: `${service.origin}/token`,
    client: { id: "c", authMethod: "none" as const },
    approvedPrivateOrigin: service.origin,
  };
  await store.locked("cn-a", (entry) => entry.write({ session, tokens: { accessToken: "access-1", refreshToken: "refresh-1", expiresAtMs: 1 }, savedAtMs: 1 }));

  const child: ChildProcess = spawn(process.execPath, ["--import", join(root, "preload.mjs"), BIN, "--config", join(root, "wolf.yaml"), "--port", "0"], {
    env: {
      HOME: root,
      PATH: "/nonexistent",
      WOLFPACK_MODELS_FILE: join(root, "models.json"),
      WORK_ENDPOINT: hub.url,
      WORK_TOKEN: "t",
      WOLFPACK_SUPERVISED: "workerd",
      WOLFPACK_SIGN_IN_PIPE: "3",
    },
    stdio: ["ignore", "pipe", "pipe", "pipe"],
  });
  let reported = "";
  child.stdio[3]!.on("data", (d) => (reported += d));
  let out = "";
  child.stdout!.on("data", (d) => (out += d));
  child.stderr!.on("data", (d) => (out += d));
  const exited = new Promise<number | null>((resolve) => child.once("close", resolve));
  cleanUp.push(async () => {
    child.kill("SIGKILL");
    await exited;
  });
  await Promise.race([service.sent, exited.then((code) => Promise.reject(new Error(`wolfd ended with ${code}:\n${out}`)))]);
  const url = /serving (http:\S+)/.exec(out)?.[1];
  const afterRestart = () =>
    tokenKeeperOn({ resolve: async () => [{ address: "10.0.0.5", family: 4 }], dial: () => "127.0.0.1", localAddresses: () => [] }, store).accessToken("cn-a");
  return { child, exited, service, url, afterRestart, reported: () => reported };
}

async function answerLate(wolfd: Awaited<ReturnType<typeof boot>>, after = 1500) {
  await Promise.race([wolfd.exited, new Promise((done) => setTimeout(done, after))]);
  wolfd.service.release();
  return wolfd.exited;
}

describe("a wolf stopped while it renews a sign-in (real process)", { timeout: 60_000 }, () => {
  it("keeps the renewed sign-in on SIGTERM", async () => {
    const wolfd = await boot();
    wolfd.child.kill("SIGTERM");
    expect(await answerLate(wolfd)).toBe(0);
    expect(await wolfd.afterRestart()).toBe("access-2");
    expect(wolfd.reported()).toBe("SD");
  });

  it("keeps the renewed sign-in on a supervised restart, past the usual cut-off", async () => {
    const wolfd = await boot();
    const asked = await fetch(`${wolfd.url}/v1/wolves/w1/settings/restart`, { method: "POST" });
    expect(asked.status).toBe(200);
    expect(await answerLate(wolfd, 10_500)).toBe(75);
    expect(await wolfd.afterRestart()).toBe("access-2");
  });
});

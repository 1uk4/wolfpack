#!/usr/bin/env node
/**
 * Install e2e for a joined machine's first wolf (work-wolfpack-ZGWxUy5): from the extracted bundle, in a temp HOME, a fake hub serves a pack
 * with wolf `e2e` on this machine; workerd (hub-KB mode, wolf.yaml generation on, a fake API key, no model call) must create the wolf dir,
 * wolf.yaml and an api-transport models.json with the shipped prompts/agents/standards beside it, and the wolf must answer /healthz on its socket.
 *   node scripts/install/e2e-wolf-start.mjs <wolfpack-bundle.tar.gz>
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const bundle = process.argv[2];
if (!bundle || !existsSync(bundle)) {
  console.error("usage: node scripts/install/e2e-wolf-start.mjs <wolfpack-bundle.tar.gz>");
  process.exit(2);
}
const tmp = mkdtempSync(path.join(os.tmpdir(), "wolf-e2e-"));
const home = path.join(tmp, "home");
mkdirSync(path.join(home, ".wolfpack", "workerd"), { recursive: true });
execFileSync("tar", ["-xzf", path.resolve(bundle), "-C", tmp]);
const top = path.join(tmp, "wolfpack");
const wolves = path.join(home, "wolves");

const pack = {
  version: 1,
  revision: 1,
  pack: { id: "e2e", name: "E2E pack", owner: "owner" },
  machines: { m1: { roles: ["worker"] } },
  wolves: { e2e: { machine: "m1" } },
};
const hub = http.createServer((req, res) => {
  res.setHeader("content-type", "application/json");
  if (req.url === "/v1/pack") {
    res.setHeader("etag", '"r1"');
    return res.end(JSON.stringify({ pack }));
  }
  res.end("{}");
});
hub.on("upgrade", (_req, sock) => sock.destroy());
await new Promise((r) => hub.listen(0, "127.0.0.1", r));
const hubUrl = `http://127.0.0.1:${hub.address().port}`;
writeFileSync(path.join(home, ".wolfpack", "workerd", "hub.json"), JSON.stringify({ hubUrl, token: "t", hostId: "m1" }), { mode: 0o600 });

const env = {
  PATH: process.env.PATH,
  HOME: home,
  WOLFPACK_HUB_KB: "1",
  WORKERD_GENERATE_WOLF_YAML: "1",
  ANTHROPIC_API_KEY: "sk-ant-e2e-fake",
};
const port = await new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.once("error", reject);
  probe.listen(0, "127.0.0.1", () => {
    const { port: p } = probe.address();
    probe.close(() => resolve(p));
  });
});
const child = spawn(process.execPath, [path.join(top, "workerd.mjs"), "--wolves", wolves, "--host", "127.0.0.1", "--port", String(port)], {
  cwd: tmp,
  env,
  stdio: ["ignore", "pipe", "pipe"],
  detached: true,
});
let log = "";
child.stdout.on("data", (d) => (log += d));
child.stderr.on("data", (d) => (log += d));

const fail = (m) => {
  console.error(`FAIL ${m}\n--- workerd log tail ---\n${log.split("\n").slice(-25).join("\n")}`);
  throw new Error(m);
};
const until = async (what, fn, ms = 30000) => {
  let lastErr;
  for (const end = Date.now() + ms; Date.now() < end;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  fail(`timed out waiting for ${what}${lastErr ? ` (last error: ${lastErr instanceof Error ? lastErr.message : lastErr})` : ""}`);
};
const getSocket = (sock) =>
  new Promise((resolve, reject) => {
    const req = http.get({ socketPath: sock, path: "/healthz" }, (res) => {
      let b = "";
      res.on("data", (d) => (b += d));
      res.on("end", () => resolve({ status: res.statusCode, body: b }));
    });
    req.on("error", reject);
  });

let ok = false;
try {
  const dir = path.join(wolves, "e2e");
  await until("the wolf's wolf.yaml", async () => existsSync(path.join(dir, "wolf.yaml")));
  const models = await until(
    "models.json",
    async () => existsSync(path.join(dir, "models.json")) && JSON.parse(readFileSync(path.join(dir, "models.json"), "utf8")),
  );
  if (models.transport !== "api") fail(`models.json transport is ${JSON.stringify(models.transport)}, want "api"`);
  const main = models.tiers?.main;
  if (!main?.model || !main?.provider) fail(`models.json has no resolved main tier: ${JSON.stringify(models.tiers)}`);
  console.log(`ok   wolf dir, wolf.yaml and an api-transport models.json written (main: ${main.provider}/${main.model})`);
  // The shipped defaults sit where the bundled code resolves them (beside workerd.mjs / one above wolfd/): known defaults are present.
  const known = { prompts: "grilling.md", agents: "worker.md", standards: null };
  for (const [sub, file] of Object.entries(known)) {
    const names = readdirSync(path.join(top, sub)).filter((f) => f.endsWith(".md"));
    if (!names.length) fail(`${sub}/ empty`);
    if (file && !names.includes(file)) fail(`${sub}/${file} missing`);
  }
  const served = await until(
    "the wolf to serve /healthz",
    async () => {
      // the socket wolfd was told to use: serve.socket of the generated wolf.yaml, else wolfd's default under the run dir
      const yaml = readFileSync(path.join(dir, "wolf.yaml"), "utf8");
      const set = /^\s*socket:\s*(\S+)/m.exec(yaml)?.[1];
      const sock = set ? path.resolve(dir, set.replace(/^["']|["']$/g, "")) : path.join(home, ".wolfpack", "run", "e2e.sock");
      if (!existsSync(sock)) throw new Error(`no socket at ${sock}`);
      const r = await getSocket(sock);
      if (r.status === 200) return r;
      throw new Error(`/healthz ${r.status}`);
    },
    60000,
  );
  console.log(`ok   wolf e2e serves /healthz on its socket (${served.body.slice(0, 80)})`);
  if (/ENOENT[^\n]*(prompts|agents|standards)|no such (prompt|agent)/i.test(log)) fail("a shipped default was not found");
  console.log("ok   prompts, agents and standards resolved");
  ok = true;
} catch (e) {
  if (!ok) console.error(String(e));
} finally {
  // workerd and its wolves share the detached process group: stop the whole group
  const exited = new Promise((r) => {
    child.once("exit", r);
    setTimeout(r, 3000);
  });
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {}
  await exited;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {}
  hub.close();
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(ok ? 0 : 1);

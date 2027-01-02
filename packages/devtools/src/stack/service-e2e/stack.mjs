import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { connectionSealContext, seal } from "../../../../client/dist/runtime/index.js";
import { KNOWN_MODELS } from "../../../../engine/dist/index.js";
import { createHubServer, createTokenStore } from "../../../../hubd/dist/index.js";
import { bridge } from "./bridge.mjs";
import { modelLogin, modelProxy } from "./model-proxy.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../../../../..");
export const SERVICE_ORIGIN = "http://10.77.0.2:8800";
export const WOLVES = ["w1", "w2"];
const LIVE_PORTS = new Set([7141, 3210, 3230, 3231, 3232, 3233, 3234]);

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function eventually(check, what, timeoutMs = 30_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try {
      const value = await check();
      if (value) return value;
    } catch (e) {
      if (Date.now() > end) throw new Error(`timed out: ${what}: ${e.message}`);
    }
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(200);
  }
}

export const freePort = () =>
  new Promise((done) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => done(LIVE_PORTS.has(port) ? freePort() : port));
    });
  });

export const unixRequest = (socketPath, method, url, body) =>
  new Promise((resolve, reject) => {
    const req = http.request({ socketPath, method, path: url, headers: { "content-type": "application/json" }, timeout: 20_000 }, async (res) => {
      let raw = "";
      for await (const chunk of res) raw += chunk;
      if (res.statusCode >= 300) return reject(new Error(`${method} ${url}: ${res.statusCode} ${raw.slice(0, 300)}`));
      resolve(raw.startsWith("{") ? JSON.parse(raw) : raw);
    });
    req.on("timeout", () => req.destroy(new Error(`${method} ${url}: timeout`))).on("error", reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });

export const socketsOf = (dir) => ({
  hubSocket: `${dir}/hub.sock`,
  workerdSocket: `${dir}/workerd.sock`,
  machineControl: `${dir}/machine.sock`,
  serviceControl: `${dir}/service.sock`,
});

export async function startStack({
  keys,
  consolePort,
  serveConsole,
  wolves = WOLVES,
  realModel = false,
  model = "claude-haiku-5-5",
  secondModel = model,
  messageCap = 12,
  modelUpstream,
  service,
  prepare,
  received,
  front,
  onStart,
}) {
  if (LIVE_PORTS.has(consolePort)) throw new Error(`port ${consolePort} belongs to the live stack`);
  const models = [model, secondModel];
  const unknown = models.find((m) => !KNOWN_MODELS.includes(m));
  if (unknown) throw new Error(`unknown model "${unknown}"`);
  if (!Number.isInteger(messageCap) || messageCap < 1) throw new Error("the message cap must be a whole number above 0");
  const login = realModel ? modelLogin(process.env) : undefined;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "svc-e2e-"));
  const steps = [() => fs.rmSync(dir, { recursive: true, force: true })];
  let stopping = false;
  async function stop({ keep = false } = {}) {
    stopping = true;
    for (const step of steps.splice(keep ? 1 : 0).reverse()) await step();
  }
  onStart?.(stop);
  const run = (name, cmd, args, options) => {
    if (stopping) throw new Error("the stack is stopping");
    const out = fs.openSync(`${dir}/logs/${name}.log`, "a");
    const c = spawn(cmd, args, { ...options, detached: true, stdio: ["pipe", out, out] });
    fs.closeSync(out);
    const gone = new Promise((done) => c.on("exit", done));
    steps.push(async () => {
      if (c.exitCode === null && c.signalCode === null) process.kill(-c.pid, "SIGKILL");
      await gone;
    });
    c.on("exit", (code) => !stopping && console.error(`${name} exited (${code}); see ${dir}/logs/${name}.log`));
    return c;
  };
  try {
    for (const sub of ["logs", "home", "hub", "console-home", ...wolves.map((w) => `wolves/${w}/work`)]) fs.mkdirSync(`${dir}/${sub}`, { recursive: true });
    const sockets = socketsOf(dir);
    const hubPort = await freePort();
    const hubUrl = `http://127.0.0.1:${hubPort}`;
    const startHub = () => createHubServer({ dataDir: `${dir}/hub`, port: hubPort, authPollMs: 100, curator: { enabled: false } });
    let hub = await startHub();
    steps.push(async () => hub && (await hub.close()));
    const inward = await bridge({ path: sockets.hubSocket }, { host: "127.0.0.1", port: front ? await front(hubPort) : hubPort });
    steps.push(() => inward.close());

    const tokens = createTokenStore(`${dir}/hub`);
    const redeem = (mint, ...rest) => tokens.redeem(tokens.mintPairingCode(mint).code, ...rest);
    const owner = redeem({ kind: "console" }, "e2e-owner", "console");
    tokens.setOwner(owner.tokenId, true);
    const api = async (method, url, body) => {
      const auth = { authorization: `Bearer ${owner.token}` };
      const etag = url.startsWith("/v1/work") ? null : (await fetch(`${hubUrl}/v1/pack`, { headers: auth })).headers.get("etag");
      const res = await fetch(hubUrl + url, {
        method,
        headers: { ...auth, "content-type": "application/json", ...(etag ? { "if-match": etag } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      received?.push(`${JSON.stringify([...res.headers])}\n${text}`);
      let answer = {};
      try {
        answer = JSON.parse(text);
      } catch {}
      if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${JSON.stringify(answer).slice(0, 300)}`);
      return answer;
    };
    const hostId = "e2e-host";
    await api("POST", "/v1/workspaces", { name: "wolfpack" });
    await api("POST", "/v1/machines", { name: hostId });
    for (const name of wolves) await api("POST", "/v1/wolves", { name, machine: hostId, roles: { wolfpack: "contributor" } });
    const machineToken = redeem({ kind: "worker", hostId }, hostId, "worker", hostId).token;
    const wolfToken = redeem({ scope: `wolf:w1@${hostId}` }, "e2e-w1").token;
    const post = async (token, url, body) => {
      const res = await fetch(hubUrl + url, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const { error } = await res.json().catch(() => ({}));
      return { status: res.status, message: error?.message ?? "" };
    };

    for (const [i, name] of wolves.entries()) {
      const wolf = `${dir}/wolves/${name}`;
      const tiers = ["main", "smart", "fast"].map((tier) => `  ${tier}: { provider: anthropic, model: ${models[i]} }\n`).join("");
      const real = realModel ? `models:\n${tiers}` : "";
      fs.writeFileSync(`${wolf}/wolf.yaml`, `name: ${name}\ncwd: ${wolf}/work\nserve:\n  socket: ${wolf}/wolfd.sock\n${real}`);
    }

    const extra = (await prepare?.(dir)) ?? {};
    const cfg = {
      dir,
      root: ROOT,
      service,
      hidden: [`${dir}/hub`, `${dir}/console-home`, ...(extra.hidden ?? [])],
      wolfArgs: extra.wolfArgs,
      readOnly: [`${dir}/logs`, `${dir}/service-requests.jsonl`],
      ...sockets,
      uid: process.getuid(),
      gid: process.getgid(),
      hubPort,
      workerdPort: await freePort(),
      wolvesDir: `${dir}/wolves`,
      home: `${dir}/home`,
      hostId,
      machineToken,
      realModel,
      wolfEnv: {},
    };
    if (realModel) {
      cfg.modelSocket = `${dir}/model.sock`;
      cfg.modelPort = await freePort();
      const countFile = `${dir}/model-messages`;
      const proxy = await modelProxy(cfg.modelSocket, { login, models, cap: messageCap, countFile, upstream: modelUpstream, log: (line) => console.log(line) });
      cfg.readOnly.push(countFile);
      steps.push(() => proxy.close());
      const via = `http://127.0.0.1:${cfg.modelPort}`;
      cfg.wolfEnv = { [login.variable]: login.placeholder, ANTHROPIC_BASE_URL: via, WOLFPACK_ANTHROPIC_BASE_URL: via };
    }
    const unshare = ["--user", "--map-root-user", "--net", "--mount", "--pid", "--fork", "--kill-child", "--mount-proc"];
    fs.writeFileSync(`${dir}/service-requests.jsonl`, "");
    run("machine", "unshare", [...unshare, process.execPath, `${HERE}/netns.mjs`], {
      env: {
        ...extra.serviceEnv,
        PATH: process.env.PATH,
        HOME: cfg.home,
        E2E_CFG: JSON.stringify(cfg),
        E2E_SERVICE_LOG: `${dir}/service-requests.jsonl`,
        E2E_SERVICE_CONTROL: sockets.serviceControl,
        E2E_KEY_HASHES: keys.map((k) => createHash("sha256").update(k).digest("hex")).join(","),
      },
    });

    const wolfd = (method, url, body) => unixRequest(sockets.workerdSocket, method, url, body);
    const thread = (id) => wolfd("GET", `/v1/threads/${encodeURIComponent(id)}`);
    const newest = (id) => wolfd("GET", `/v1/threads/${encodeURIComponent(id)}?limit=1`);
    const ready = (name) => eventually(() => newest(`${name}/home`), `${name} answers (see ${dir}/logs/machine.log)`, 60_000);
    for (const name of wolves) await ready(name);

    let console_;
    if (serveConsole) {
      const served = await serveConsole({ hubUrl, dir });
      steps.push(() => served.close());
      console_ = served.url;
    } else if (consolePort) {
      const app = `${ROOT}/apps/console`;
      console_ = `http://127.0.0.1:${consolePort}`;
      run(
        "console",
        "setpriv",
        [
          "--pdeathsig",
          "KILL",
          "unshare",
          "--user",
          "--map-current-user",
          "--mount",
          "--pid",
          "--fork",
          "--kill-child",
          "--mount-proc",
          process.execPath,
          `${HERE}/../../preview/runtime-preview-shell.mjs`,
          "dev",
          String(consolePort),
          app,
          `${app}/node_modules/next/dist/bin/next`,
        ],
        {
          cwd: ROOT,
          env: {
            PATH: process.env.PATH,
            HOME: `${dir}/console-home`,
            WOLFPACK_HUB_URL: hubUrl,
            HUBD_PUBLIC_URL: hubUrl,
            WOLFPACK_CONSOLE_PUBLIC_ORIGIN: console_,
          },
        },
      );
      await eventually(async () => (await fetch(console_)).ok, "the console answers", 180_000);
    }

    const idle = (id) => eventually(async () => !(await newest(id)).busy, `${id} is idle`);
    async function say(id, input) {
      const replies = async () => (await thread(id)).messages.filter((m) => m.role === "assistant" && m.text);
      await idle(id);
      const before = (await replies()).length;
      await wolfd("POST", `/v1/threads/${encodeURIComponent(id)}/submit`, { input, whenBusy: "reject" });
      return eventually(async () => {
        const all = await replies();
        return all.length > before && !(await thread(id)).busy && all.at(-1).text;
      }, `${id} finishes its turn`);
    }
    async function sealed(wolf, connectionId, key) {
      const { wolfKey } = await api("GET", `/v1/wolves/${wolf}/connections`);
      const changeId = `ch-${randomUUID()}`;
      const url = `${SERVICE_ORIGIN}/mcp`;
      const bound = { wolf, connectionId, changeId, url, keyHeader: "Authorization", privateOrigin: SERVICE_ORIGIN };
      const text = await seal(wolfKey.publicKey, { ...connectionSealContext(bound), key, issuedAt: Date.now() });
      return { fingerprint: wolfKey.fingerprint, changeId, sealed: text, privateOrigin: SERVICE_ORIGIN };
    }

    return {
      dir,
      hubUrl,
      api,
      post,
      tokens: { machine: machineToken, wolf: wolfToken },
      idle,
      say,
      turn: (id, steps) => say(id, `!calls ${JSON.stringify(steps)}`),
      sealed,
      stop,
      thread,
      wolfd,
      pairUrl: console_ && `${console_}/#/pair?code=${tokens.mintPairingCode({ kind: "browser", isOwner: true }).code}`,
      console: console_,
      service: (change) => unixRequest(sockets.serviceControl, "POST", "/", change),
      requests: () =>
        fs
          .readFileSync(`${dir}/service-requests.jsonl`, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l)),
      signalWolfd: (name, signal) => unixRequest(sockets.machineControl, "POST", `/signal?wolf=${name}&signal=${signal}`),
      async restartWolfd(name, signal = "SIGTERM") {
        await unixRequest(sockets.machineControl, "POST", `/restart?wolf=${name}&signal=${signal}`);
        await ready(name);
      },
      async stopHub() {
        await hub.close();
        hub = undefined;
      },
      async startHub() {
        hub = await startHub();
        await eventually(() => api("GET", `/v1/threads/${encodeURIComponent("w1/home")}`), "the machine is linked to the hub again", 60_000);
      },
    };
  } catch (e) {
    if (!stopping) console.error(`stack failed; folder kept at ${dir}`);
    await stop({ keep: true });
    throw e;
  }
}

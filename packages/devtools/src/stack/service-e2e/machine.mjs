import http from "node:http";
import { fileURLToPath } from "node:url";
import { runWorkerd } from "../../../../workerd/dist/index.js";
import { bridge } from "./bridge.mjs";

const cfg = JSON.parse(process.env.E2E_CFG);
const scripted = [process.execPath, fileURLToPath(new URL("./scripted-wolfd.mjs", import.meta.url)), ...(cfg.wolfArgs ?? [])];
await bridge({ host: "127.0.0.1", port: cfg.hubPort }, { path: cfg.hubSocket });
if (cfg.modelSocket) await bridge({ host: "127.0.0.1", port: cfg.modelPort }, { path: cfg.modelSocket });
const hubUrl = `http://127.0.0.1:${cfg.hubPort}`;
const workerd = await runWorkerd({
  wolvesDir: cfg.wolvesDir,
  port: cfg.workerdPort,
  ...(cfg.realModel ? {} : { command: scripted }),
  env: { PATH: process.env.PATH, HOME: cfg.home, WORK_ENDPOINT: hubUrl, WORK_TOKEN: cfg.machineToken, ...cfg.wolfEnv },
  hub: { hubUrl, token: cfg.machineToken, hostId: cfg.hostId },
  configDir: `${cfg.dir}/workerd`,
  kbMirrorDir: `${cfg.dir}/kb-mirror`,
  kbOps: `${cfg.dir}/librarian`,
  outboxDir: `${cfg.dir}/outbox`,
  feed: false,
  usage: false,
  presenceEveryMs: 500,
  linkOptions: { baseMs: 100, capMs: 500 },
  log: (line) => console.log(line),
});
await bridge({ path: cfg.workerdSocket }, { host: "127.0.0.1", port: cfg.workerdPort });
const pidOf = (wolf) => workerd.supervisor.status().find((w) => w.name === wolf)?.pid;
http
  .createServer(async (req, res) => {
    const { pathname, searchParams } = new URL(req.url, "http://x");
    const wolf = searchParams.get("wolf");
    const signal = searchParams.get("signal") ?? "SIGTERM";
    const before = pidOf(wolf);
    process.kill(before, signal);
    if (pathname === "/signal") return void res.end("ok");
    while (!pidOf(wolf) || pidOf(wolf) === before) await new Promise((r) => setTimeout(r, 100));
    res.end("ok");
  })
  .listen(cfg.machineControl);
console.log("machine: ready");

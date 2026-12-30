#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { eventually, socketsOf, unixRequest } from "./stack.mjs";

const STATE = path.join(os.tmpdir(), `wolfpack-svc-e2e-${process.getuid()}.json`);
const HAND_KEY = "fake-key-for-the-local-test-shop";
const read = () => {
  try {
    return JSON.parse(fs.readFileSync(STATE, "utf8"));
  } catch {
    return undefined;
  }
};
const running = (rec) => {
  try {
    return (
      rec &&
      fs
        .readFileSync(`/proc/${rec.pid}/cmdline`, "utf8")
        .split("\0")
        .some((a) => a.endsWith("service-e2e/run.mjs"))
    );
  } catch {
    return false;
  }
};
const show = (rec) =>
  console.log(
    [
      `console:  ${rec.console}   sign in: ${rec.pairUrl}`,
      `add:      wolf w1 > Connections > Other service   address ${rec.serviceUrl}   key ${HAND_KEY}`,
      ...(rec.asked ? [`waiting:  wolf w1, home thread: ${rec.asked} waits for your OK (hub-down / hub-up stop and start the hub)`] : []),
      `folder:   ${rec.dir}   (service log: service-requests.jsonl; logs/)`,
      `model:    ${rec.realModel ? "real" : 'scripted: a chat line `!calls [["service_tools",{}]]` runs tools'}`,
      `stop:     node ${path.relative(process.cwd(), fileURLToPath(import.meta.url))} stop`,
    ].join("\n"),
  );

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    keep: { type: "boolean" },
    only: { type: "string" },
    ask: { type: "boolean" },
    "console-port": { type: "string" },
    "real-model": { type: "boolean" },
    model: { type: "string" },
    "second-model": { type: "string" },
    "message-cap": { type: "string" },
  },
});
const [action = "check"] = positionals;
const rec = read();

if (action === "check") {
  const { check } = await import("./check.mjs");
  process.exit(await check({ keep: values.keep, only: values.only }));
} else if (action === "check-sign-in") {
  const { checkSignIn } = await import("./check-sign-in.mjs");
  process.exit(await checkSignIn({ keep: values.keep }));
} else if (action === "check-google") {
  const { checkGoogle } = await import("./check-google.mjs");
  process.exit(await checkGoogle({ keep: values.keep }));
} else if (action === "check-sign-in-console") {
  const { checkSignInConsole } = await import("./check-sign-in-console.mjs");
  process.exit(await checkSignInConsole({ keep: values.keep }));
} else if (action === "serve") {
  if (running(rec)) throw new Error(`already running (pid ${rec.pid})`);
  const { startStack, SERVICE_ORIGIN } = await import("./stack.mjs");
  const port = Number(values["console-port"] ?? 3290);
  const realModel = values["real-model"] ?? false;
  const cap = values["message-cap"];
  const s = await startStack({
    keys: [HAND_KEY, `${HAND_KEY}-2`],
    consolePort: port,
    realModel,
    model: values.model,
    secondModel: values["second-model"],
    messageCap: cap === undefined ? undefined : Number(cap),
  });
  let stopping;
  const end = () => (stopping ??= s.stop());
  const stop = async () => {
    await end();
    fs.rmSync(STATE, { force: true });
    process.exit(0);
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, stop);
  let asked;
  try {
    asked = values.ask ? await (await import("./asks.mjs")).waitingAsk(s, HAND_KEY) : undefined;
  } catch (e) {
    await end();
    throw e;
  }
  const now = { asked, pid: process.pid, dir: s.dir, console: s.console, pairUrl: s.pairUrl, serviceUrl: `${SERVICE_ORIGIN}/mcp`, realModel };
  fs.writeFileSync(STATE, JSON.stringify(now), { mode: 0o600 });
  show(now);
  let up = true;
  const hub = async (want) => {
    if (want === up) return;
    up = want;
    await (want ? s.startHub() : s.stopHub());
    console.log(`hub ${want ? "up" : "down"}`);
  };
  process.on("SIGUSR1", () => void hub(false));
  process.on("SIGUSR2", () => void hub(true));
} else if (action === "start") {
  if (running(rec)) throw new Error(`already running (pid ${rec.pid})`);
  fs.rmSync(STATE, { force: true });
  const log = path.join(os.tmpdir(), `wolfpack-svc-e2e-${process.getuid()}.log`);
  const out = fs.openSync(log, "w", 0o600);
  const args = [fileURLToPath(import.meta.url), "serve", ...process.argv.slice(2).filter((a) => a !== "start")];
  const child = spawn(process.execPath, args, { detached: true, stdio: ["ignore", out, out] });
  child.unref();
  let dead = false;
  child.on("exit", () => (dead = true));
  await eventually(() => dead || read(), `the stack starts (see ${log})`, 300_000);
  if (dead) throw new Error(`the stack did not start; see ${log}`);
  show(read());
  process.exit(0);
} else if (!running(rec)) {
  console.log("not running");
  fs.rmSync(STATE, { force: true });
} else if (action === "status") show(rec);
else if (action === "stop") {
  process.kill(rec.pid, "SIGTERM");
  await eventually(() => !running(rec), "it exits", 30_000);
  console.log("stopped");
} else if (action === "hub-down" || action === "hub-up") {
  process.kill(rec.pid, action === "hub-down" ? "SIGUSR1" : "SIGUSR2");
  console.log(action);
} else if (action === "change-tool" || action === "restore-tool") {
  console.log(await unixRequest(socketsOf(rec.dir).serviceControl, "POST", "/", { changed: action === "change-tool" }));
} else throw new Error(`unknown action "${action}"`);

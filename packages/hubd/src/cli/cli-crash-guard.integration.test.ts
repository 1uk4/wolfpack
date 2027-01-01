// wolfpack-test: no-cache
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sandboxPaths } from "@wolfpack/engine";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { kbLockFile } from "../services/kb/kb-commits.js";

const BIN = fileURLToPath(new URL("../../dist/cli/cli.js", import.meta.url));
let root: string;
let child: ChildProcess | undefined;
let exited: Promise<number | null>;
let out: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "hubd-guard-"));
});
afterEach(async () => {
  child?.kill("SIGKILL");
  await exited;
  child = undefined;
  rmSync(root, { recursive: true, force: true });
});

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });

async function boot(code: string): Promise<void> {
  const port = await freePort();
  out = "";
  const preload = `data:text/javascript,${encodeURIComponent(code)}`;
  child = spawn(process.execPath, ["--import", preload, BIN, "serve", "--data-dir", join(root, "data"), "--port", String(port)], {
    env: { HOME: root, PATH: "/nonexistent", HUBD_CURATOR: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout!.on("data", (d) => (out += d));
  child.stderr!.on("data", (d) => (out += d));
  exited = new Promise((resolve) => child!.once("close", resolve));
}

async function seen(pattern: RegExp): Promise<RegExpExecArray> {
  for (let i = 0; i < 1000; i++) {
    const found = pattern.exec(out);
    if (found) return found;
    if (child!.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`hubd did not print ${pattern} (exit ${child!.exitCode}):\n${out}`);
}

const failFirstPollStop = `const set = globalThis.setInterval, clear = globalThis.clearInterval, polls = new Set();
globalThis.setInterval = (fn, ms, ...rest) => {
  const timer = set(fn, ms, ...rest);
  if (ms === 1000) polls.add(timer);
  return timer;
};
let failed = false;
globalThis.clearInterval = (timer) => {
  if (!failed && polls.has(timer)) {
    failed = true;
    throw new Error("stuck timer");
  }
  clear(timer);
};`;

const holdFirstServerClose = `import net from "node:net";
const close = net.Server.prototype.close;
net.Server.prototype.close = function (done) {
  net.Server.prototype.close = close;
  process.once("SIGUSR2", () => close.call(this, done));
  console.log("server close held");
  return this;
};
process.on("SIGTERM", () => console.log("got SIGTERM"));`;

const stopOnListening = `const write = process.stdout.write.bind(process.stdout);
process.stdout.write = (chunk, ...rest) => {
  const sent = write(chunk, ...rest);
  if (String(chunk).includes("listening on")) process.kill(process.pid, "SIGTERM");
  return sent;
};`;

describe("hubd crash guard (real process)", () => {
  it("stays up after a stray rejection, still answers, and counts it", async () => {
    await boot(`process.on("SIGUSR2", () => void Promise.reject(new Error("stray")));`);
    const url = (await seen(/listening on (http:\S+)/))[1]!;
    child!.kill("SIGUSR2");
    await seen(/\[hubd\] Unhandled rejection #1 after start[\s\S]*stray/);
    const health = (await (await fetch(`${url}/healthz`)).json()) as { postStartRejections: number };
    expect(health.postStartRejections).toBe(1);
  });

  it("exits 1 on an unhandled rejection during startup", async () => {
    const early = `import net from "node:net";
const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function (...args) {
  net.Server.prototype.listen = listen;
  void Promise.reject(new Error("early"));
  setTimeout(() => listen.apply(this, args), 100);
  return this;
};`;
    await boot(early);
    expect(await exited).toBe(1);
    expect(out).toMatch(/\[hubd\] Unhandled rejection during startup[\s\S]*early/);
    expect(out).not.toContain("listening");
  });

  it("closes cleanly on a SIGTERM sent the moment it says it is listening", async () => {
    await boot(stopOnListening);
    expect(await exited).toBe(0);
  });

  it("exits 1 on SIGTERM when a close fails", async () => {
    await boot("");
    await seen(/listening on/);
    const runDir = sandboxPaths(join(root, "data")).runDir;
    chmodSync(runDir, 0o500);
    child!.kill("SIGTERM");
    const code = await exited;
    chmodSync(runDir, 0o700);
    expect(code).toBe(1);
  });

  it("exits 1 with both writers closed when a part throws during SIGTERM", async () => {
    await boot(failFirstPollStop);
    await seen(/listening on/);
    child!.kill("SIGTERM");
    expect(await exited).toBe(1);
    expect(out).toMatch(/closing health failed: stuck timer/);
    const data = join(root, "data");
    expect(existsSync(sandboxPaths(data).workServerLock)).toBe(false);
    expect(existsSync(kbLockFile(data))).toBe(false);
  });

  it("keeps the first shutdown's exit code 1 when a second SIGTERM arrives", async () => {
    await boot(`${holdFirstServerClose}\n${failFirstPollStop}`);
    await seen(/listening on/);
    child!.kill("SIGTERM");
    await seen(/server close held/);
    child!.kill("SIGTERM");
    await seen(/got SIGTERM[\s\S]*got SIGTERM/);
    child!.kill("SIGUSR2");
    expect(await exited).toBe(1);
  });
});

// wolfpack-test: no-cache
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const BIN = fileURLToPath(new URL("../../dist/bin/workerd.js", import.meta.url));
let root: string;
let child: ChildProcess | undefined;
let exited: Promise<number | null>;
let out: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "workerd-guard-"));
});
afterEach(async () => {
  child?.kill("SIGKILL");
  await exited;
  child = undefined;
  rmSync(root, { recursive: true, force: true });
});

function boot(code: string): void {
  out = "";
  const preload = `data:text/javascript,${encodeURIComponent(code)}`;
  child = spawn(process.execPath, ["--import", preload, BIN, "--wolves", join(root, "wolves"), "--port", "0"], {
    env: { HOME: root, PATH: "/nonexistent", WOLFPACK_SINGLE_MAC: "1" },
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
  throw new Error(`workerd did not print ${pattern} (exit ${child!.exitCode}):\n${out}`);
}

describe("workerd crash guard (real process)", () => {
  it("stays up after a stray rejection, still answers, and counts it", async () => {
    boot(`process.on("SIGUSR2", () => void Promise.reject(new Error("stray")));`);
    const url = (await seen(/serving (http:\S+)/))[1]!;
    child!.kill("SIGUSR2");
    await seen(/\[workerd\] Unhandled rejection #1 after start[\s\S]*stray/);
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
    boot(early);
    expect(await exited).toBe(1);
    expect(out).toMatch(/\[workerd\] Unhandled rejection during startup[\s\S]*early/);
    expect(out).not.toContain("serving");
  });
});

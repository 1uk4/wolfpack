// wolfpack-test: no-cache
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const BIN = fileURLToPath(new URL("../../dist/bin/wolfd.js", import.meta.url));
let root: string;
let child: ChildProcess | undefined;
let exited: Promise<number | null>;
let out: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "wolfd-guard-"));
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
  mkdirSync(join(root, "work"));
});
afterEach(async () => {
  child?.kill("SIGKILL");
  await exited;
  child = undefined;
  rmSync(root, { recursive: true, force: true });
});

/** Boots the built wolfd with a wolf.yaml plug-in whose entry runs `code` inside the wolf's process. */
function boot(code: string): void {
  const plugin = join(root, "plugins", "fault");
  mkdirSync(plugin, { recursive: true });
  writeFileSync(join(plugin, "package.json"), JSON.stringify({ type: "module", wolfpack: { apiVersion: 1, entry: "./index.js" } }));
  writeFileSync(join(plugin, "index.js"), `${code}\nexport default { apiVersion: 1 };\n`);
  writeFileSync(join(root, "wolf.yaml"), `name: guardwolf\ncwd: ${join(root, "work")}\nplugins: [fault]\n`);
  out = "";
  child = spawn(process.execPath, [BIN, "--config", join(root, "wolf.yaml"), "--port", "0"], {
    env: { HOME: root, PATH: "/nonexistent", WOLFPACK_MODELS_FILE: join(root, "models.json"), WOLFPACK_PLUGINS_DIR: join(root, "plugins") },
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
  throw new Error(`wolfd did not print ${pattern} (exit ${child!.exitCode}):\n${out}`);
}

const serving = async () => (await seen(/serving (http:\S+)/))[1]!;

describe("wolfd crash guard (real process)", () => {
  it("stays up after a stray rejection, still answers, and counts it", async () => {
    boot(`process.on("SIGUSR2", () => void Promise.reject(new Error("stray")));`);
    const url = await serving();
    child!.kill("SIGUSR2");
    await seen(/Unhandled rejection #1 after start[\s\S]*stray/);
    const health = (await (await fetch(`${url}/healthz`)).json()) as { postStartRejections: number };
    expect(health.postStartRejections).toBe(1);
  });

  it("stays up and answers when whoever read its output is gone", async () => {
    const done = join(root, "logged");
    boot(`import { writeFileSync } from "node:fs";
process.on("SIGUSR2", () => {
  console.warn("first warning");
  setTimeout(() => { console.error("second"); process.stdout.write("third\\n"); process.stderr.write("fourth\\n"); }, 50);
  setTimeout(() => writeFileSync(${JSON.stringify(done)}, ""), 200);
});`);
    const url = await serving();
    child!.stdout!.destroy();
    child!.stderr!.destroy();
    child!.kill("SIGUSR2");
    for (let i = 0; i < 500 && !existsSync(done) && child!.exitCode === null; i++) await new Promise((r) => setTimeout(r, 20));
    expect(child!.exitCode).toBeNull();
    expect((await fetch(`${url}/healthz`)).status).toBe(200);
  });

  it("exits 1 on an uncaught exception after start", async () => {
    boot(`process.on("SIGUSR2", () => { throw new Error("broken"); });`);
    await serving();
    child!.kill("SIGUSR2");
    expect(await exited).toBe(1);
    expect(out).toMatch(/Uncaught exception[\s\S]*broken/);
  });

  it("exits 1 on an unhandled rejection during startup", async () => {
    boot(`void Promise.reject(new Error("early"));\nawait new Promise((r) => setTimeout(r, 50));`);
    expect(await exited).toBe(1);
    expect(out).toMatch(/during startup[\s\S]*early/);
    expect(out).not.toContain("serving");
  });
});

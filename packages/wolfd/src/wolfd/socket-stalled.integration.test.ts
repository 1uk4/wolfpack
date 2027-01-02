import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startWolf, type RunningWolf } from "./run.js";

const bin = new URL("../../dist/bin/wolfd.js", import.meta.url).pathname;
let root = "";
let first: ChildProcess | undefined;
let second: RunningWolf | undefined;
afterEach(async () => {
  first?.kill("SIGKILL");
  first = undefined;
  await second?.close();
  second = undefined;
  if (root) rmSync(root, { recursive: true, force: true });
});

const holdsSession = (pid: number) =>
  readdirSync(`/proc/${pid}/fd`).some((fd) => {
    try {
      return readlinkSync(`/proc/${pid}/fd/${fd}`).endsWith("/session.sqlite");
    } catch {
      return false;
    }
  });

describe("a second wolfd on the den of one that stopped answering", { timeout: 60_000 }, () => {
  it.skipIf(!existsSync(bin))("refuses to start and leaves the first one's socket", async () => {
    root = mkdtempSync(join(tmpdir(), "wst-"));
    const tier = { model: "claude-haiku-5-5", modelSource: "default", provider: "anthropic", piModel: "anthropic/claude-haiku-5-5" };
    const models = join(root, "models.json");
    writeFileSync(
      models,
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
    const config = join(root, "wolf.yaml");
    writeFileSync(config, `name: stalled\ncwd: ${join(root, "work")}\n`);
    const socket = join(root, "w.sock");
    const env = { WOLFPACK_MODELS_FILE: models, HOME: root, PATH: "/nonexistent" };
    first = spawn(process.execPath, [bin, "--config", config, "--socket", socket], { env, stdio: ["ignore", "pipe", "ignore"] });
    await new Promise<void>((resolve, reject) => {
      first!.stdout!.on("data", (d) => String(d).includes("serving") && resolve());
      first!.once("exit", (code) => reject(new Error(`first wolfd exited ${code}`)));
    });
    first.kill("SIGSTOP");
    const inode = statSync(socket).ino;

    const started = startWolf({ configPath: config, env, home: root, socket }).then((w) => (second = w));

    await started.catch(() => undefined);
    await expect(started).rejects.toThrow(/did not answer/);
    expect(statSync(socket).ino).toBe(inode);
  });
});

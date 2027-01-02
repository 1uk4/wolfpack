import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startWolf, type RunningWolf } from "./run.js";
import { prepareSocketPath } from "./socket.js";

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

describe("a second wolfd on the den of one that stopped answering", { timeout: 60_000 }, () => {
  it("refuses to start and leaves the first one's socket", async () => {
    expect(existsSync(bin), "wolfd is not built: build packages/wolfd first").toBe(true);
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

    await expect(started).rejects.toThrow(/did not answer/);
    expect(statSync(socket).ino).toBe(inode);
  });
});

describe("a refusing socket on macOS", () => {
  it("is refused while lsof gives a pid and removed once it finds nothing", async () => {
    root = mkdtempSync(join(tmpdir(), "wst-"));
    mkdirSync(join(root, "real"));
    symlinkSync(join(root, "real"), join(root, "link"));
    const socket = join(root, "link", "w.sock");
    spawnSync(process.execPath, ["-e", "require('net').createServer().listen(process.argv[1], () => process.kill(process.pid, 'SIGKILL'))", socket]);
    type Host = NonNullable<Parameters<typeof prepareSocketPath>[1]>;
    const asked: string[][] = [];
    const mac = (...result: Parameters<Parameters<Host["run"]>[3]>): Host => ({
      platform: "darwin",
      run: (_f, args, _o, done) => {
        asked.push(args);
        done(...result);
      },
    });

    await expect(prepareSocketPath(socket, mac(null, "4242\n", ""))).rejects.toThrow(/did not answer/);
    expect(existsSync(socket)).toBe(true);
    await prepareSocketPath(socket, mac({ code: 1 }, "", ""));
    expect(existsSync(socket)).toBe(false);
    expect(asked).toEqual([
      ["-w", "-t", socket],
      ["-w", "-t", socket],
    ]);
  });
});

/**
 * wolfpack-dev ci flake scan|next|start|repro|prove|collect|finish, or ci check (ci/check.ts)
 * Wires gh, git, the flake log and the clock into runFlake (ci/flake/flake.ts) runStart (ci/flake/start.ts), runRepro (ci/flake/repro.ts), runProve (ci/flake/prove.ts), runCollect (ci/flake/collect.ts) and runFinish (ci/flake/finish.ts), which hold the behaviour.
 */
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { loadConfig } from "@wolfpack/cli/config";
import { startOf } from "@wolfpack/engine";
import { EXIT } from "../ci/exit.js";
import type { FlakePort } from "../ci/flake/port.js";
import { CliError } from "../errors.js";
import { runCollect } from "../ci/flake/collect.js";
import { runFinish } from "../ci/flake/finish.js";
import { runFlake } from "../ci/flake/flake.js";
import { runRepro } from "../ci/flake/repro.js";
import { runStart, type StartPort, type Step } from "../ci/flake/start.js";
import { testSettings } from "../test-runner.js";
import { buildCommands, detectPm } from "../pm.js";

function run(cmd: "gh" | "git", args: string[], cwd?: string, env?: Record<string, string>): string {
  try {
    return execFileSync(cmd, args, { cwd, env: { ...process.env, ...env }, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stderr?: string };
    if (e.code === "ENOENT") throw new CliError(cmd, `${cmd} is not installed`);
    const why = e.stderr?.trim().split("\n").slice(0, 3).join(" ") || e.message;
    throw new CliError(cmd, `${cmd} ${args[0]} failed: ${why}`);
  }
}

/** One setup command in its own process group, so a time limit or a signal takes its children with it. */
function step({ cmd, args }: Step, cwd: string, log: string, timeoutMs: number): Promise<"ok" | "failed" | "timeout"> {
  const out = openSync(log, "a");
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, detached: true, stdio: ["ignore", out, out] });
    let timedOut = false;
    const kill = (): void => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        // already gone
      }
    };
    const interrupted = (): void => {
      kill();
      process.exit(1);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);
    const done = (ok: boolean): void => {
      clearTimeout(timer);
      process.off("SIGINT", interrupted).off("SIGTERM", interrupted).off("SIGHUP", interrupted);
      closeSync(out);
      resolve(timedOut ? "timeout" : ok ? "ok" : "failed");
    };
    process.on("SIGINT", interrupted).on("SIGTERM", interrupted).on("SIGHUP", interrupted);
    child.once("error", () => done(false));
    child.once("exit", (code) => done(code === 0));
  });
}

export async function ciCmd(argv: string[]): Promise<number> {
  const [group, ...rest] = argv;
  if (group === "check") return (await import("../ci/check.js")).runCheck(rest);
  if (group !== "flake") throw new CliError("usage", "Usage: ci flake <scan|next|start|repro|prove|collect|finish> … or ci check", { exitCode: EXIT.usage });
  const root = run("git", ["rev-parse", "--show-toplevel"]).trim();
  const port: FlakePort = {
    gh: (args) => run("gh", args, root),
    git: (args, env) => run("git", args, root, env),
    readLog: (path) => (existsSync(path) ? readFileSync(path, "utf8") : ""),
    appendLog: (path, text) => {
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, text);
    },
    now: () => new Date(),
    print: (text) => console.log(text),
    warn: (text) => console.error(`warning: ${text}`),
  };
  if (!["start", "repro", "prove", "collect", "finish"].includes(rest[0] ?? "")) {
    runFlake(rest, port);
    return EXIT.ok;
  }
  const pidStart = startOf(process.pid, undefined, true);
  if (!pidStart) throw new CliError("ps", "cannot read this process's start time");
  const startPort: StartPort = {
    ...port,
    home: join(homedir(), ".wolfpack", "flakes"),
    self: { pid: process.pid, pidStart },
    processStart: (pid) => startOf(pid, undefined, true),
    buildSteps: (worktree) => buildCommands(detectPm(worktree)),
    packageBuild: (worktree) => ({ cmd: detectPm(worktree), args: ["run", "build"] }),
    step,
  };
  if (rest[0] === "collect") {
    await runCollect(rest.slice(1), startPort);
    return EXIT.ok;
  }
  if (rest[0] === "finish") {
    await runFinish(rest.slice(1), startPort);
    return EXIT.ok;
  }
  if (rest[0] !== "start") {
    const measuring = { ...startPort, queue: { slots: testSettings(loadConfig(), process.env).slots } };
    if (rest[0] === "repro") return runRepro(rest.slice(1), measuring);
    // Imported here so the other commands do not load typescript.
    return (await import("../ci/flake/prove.js")).runProve(rest.slice(1), measuring);
  }
  await runStart(rest.slice(1), startPort);
  return EXIT.ok;
}

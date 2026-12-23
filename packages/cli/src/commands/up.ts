/**
 * `wolfpack up`: a pack of one in the foreground (work-wolfpack-oi44X7Z). Scaffolds one wolf under the pack home,
 * starts wolfd for it and the console against it, prints the console URL, and stops both on Ctrl-C.
 * Needs Node, pnpm and one Anthropic API key (or `--subscription`). No hub, Docker, VPS, Tailscale or launchd.
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveModelTable, STARTER_PACK_MODELS } from "@wolfpack/engine";
import { CliError } from "../cli/errors.js";
import type { Flags } from "../cli/table.js";
import { promptSecret } from "../core/prompts.js";

import { DEFAULT_CONSOLE_PORT, DEFAULT_WOLFD_PORT, findRepoRoot, parsePort, portFree, readEnvKey } from "../core/local-pack.js";

const DEFAULT_WOLF = "scout";

export interface UpOptions {
  home: string;
  wolf: string;
  wolfdPort: number;
  consolePort: number;
  subscription: boolean;
}

/** Flags beat env beat defaults. The pack home is $WOLFPACK_HOME or ~/.wolfpack. */
export function resolveUpOptions(flags: Flags, env: NodeJS.ProcessEnv, homedir = os.homedir()): UpOptions {
  const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  const wolf = str(flags.wolf) ?? DEFAULT_WOLF;
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(wolf)) throw new CliError("usage", `wolf name "${wolf}" must be lowercase letters, digits and dashes`);
  const opts: UpOptions = {
    home: env.WOLFPACK_HOME || path.join(homedir, ".wolfpack"),
    wolf,
    wolfdPort: parsePort("--wolfd-port", flags["wolfd-port"] ?? env.WOLFPACK_UP_WOLFD_PORT, DEFAULT_WOLFD_PORT),
    consolePort: parsePort("--console-port", flags["console-port"] ?? env.WOLFPACK_UP_CONSOLE_PORT, DEFAULT_CONSOLE_PORT),
    subscription: flags.subscription === true,
  };
  if (opts.wolfdPort === opts.consolePort) throw new CliError("usage", "the wolfd and console ports must differ");
  return opts;
}

/** Set KEY=value in .env text, keeping every other line; replaces an existing KEY line. */
export function mergeEnvLine(content: string, key: string, value: string): string {
  const lines = content === "" ? [] : content.replace(/\n$/, "").split("\n");
  const re = new RegExp(`^\\s*(export\\s+)?${key}\\s*=`);
  const i = lines.findIndex((l) => re.test(l));
  if (i >= 0) lines[i] = `${key}=${value}`;
  else lines.push(`${key}=${value}`);
  return `${lines.join("\n")}\n`;
}

/** Write KEY=value into <file>, mode 600 (also tightens an existing file). */
export function writeEnvKey(file: string, key: string, value: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const cur = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  fs.writeFileSync(file, mergeEnvLine(cur, key, value), { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

/** The generated models.json: the starter tiers on the chosen transport. */
export function defaultModels(subscription: boolean): string {
  const table = resolveModelTable({
    pack: STARTER_PACK_MODELS,
    wolf: { transport: subscription ? "subscription" : "api" },
    location: "local",
  });
  return `${JSON.stringify(table, null, 2)}\n`;
}

/** Create <home>/wolves/<wolf> with wolf.yaml, AGENTS.md and models.json. Existing files are never overwritten, except models.json follows the transport. */
export function scaffoldWolf(o: Pick<UpOptions, "home" | "wolf" | "subscription">): { dir: string; created: boolean } {
  const dir = path.join(o.home, "wolves", o.wolf);
  const created = !fs.existsSync(path.join(dir, "wolf.yaml"));
  for (const sub of ["agent", "workspace", "den"]) fs.mkdirSync(path.join(dir, sub), { recursive: true });
  const keep = (rel: string, text: string) => {
    const f = path.join(dir, rel);
    if (!fs.existsSync(f)) fs.writeFileSync(f, text);
  };
  const q = JSON.stringify;
  keep(
    "wolf.yaml",
    `name: ${q(o.wolf)}\nidentity: ${q(path.join(dir, "agent/AGENTS.md"))}\ncwd: ${q(path.join(dir, "workspace"))}\nextensions: []\nworkspaces: []\n`,
  );
  keep("agent/AGENTS.md", `# ${o.wolf}\n\nYou are ${o.wolf}, a helpful assistant running in a local Wolfpack. Be brief and clear.\n`);
  fs.writeFileSync(path.join(dir, "models.json"), defaultModels(o.subscription));
  return { dir, created };
}

const HUB_ENV = ["WORK_ENDPOINT", "WORK_TOKEN", "WOLFPACK_HUB_URL", "WOLFPACK_HUB_TOKEN", "WOLFPACK_TOKEN_FILE", "CREDENTIALS_DIRECTORY"];

/** The env for wolfd and the console: a pack of one has no hub, so inherited hub settings are dropped (else wolfd looks up workspace instructions there and logs a 404). */
export function localChildEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out = { ...env };
  for (const k of HUB_ENV) delete out[k];
  return out;
}

async function waitHttp(url: string, ms: number, dead: () => boolean): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end && !dead()) {
    try {
      await fetch(url, { signal: AbortSignal.timeout(2000) });
      return true;
    } catch {
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  return false;
}

const repoRoot = () => findRepoRoot(path.dirname(new URL(import.meta.url).pathname));

function pipe(name: string, c: ChildProcess): void {
  for (const [stream, out] of [
    [c.stdout, process.stdout],
    [c.stderr, process.stderr],
  ] as const) {
    let buf = "";
    stream?.on("data", (d: Buffer) => {
      buf += d.toString();
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const l of lines) out.write(`[${name}] ${l}\n`);
    });
  }
}

export async function upCmd(flags: Flags, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const o = resolveUpOptions(flags, env);
  const root = repoRoot();
  const wolfdBin = path.join(root, "packages/wolfd/dist/bin/wolfd.js");
  const nextBin = path.join(root, "apps/console/node_modules/next/dist/bin/next");
  if (!fs.existsSync(wolfdBin) || !fs.existsSync(nextBin))
    throw new CliError("not_ready", "this checkout is not built: run ./install.sh (or pnpm install && pnpm build) first");

  const envFile = path.join(o.home, ".env");
  const fileText = fs.existsSync(envFile) ? fs.readFileSync(envFile, "utf8") : "";
  let key = env.ANTHROPIC_API_KEY || readEnvKey(fileText, "ANTHROPIC_API_KEY");
  if (!key && !o.subscription) {
    if (!process.stdin.isTTY)
      throw new CliError("usage", `no ANTHROPIC_API_KEY: export it, put it in ${envFile}, or pass --subscription to use your Claude login`);
    key = await promptSecret("Anthropic API key (from console.anthropic.com, saved to " + envFile + ")");
    if (!key) throw new CliError("usage", "no API key given");
    writeEnvKey(envFile, "ANTHROPIC_API_KEY", key);
  }
  for (const [what, port] of [
    ["wolfd", o.wolfdPort],
    ["console", o.consolePort],
  ] as const) {
    if (!(await portFree(port))) throw new CliError("conflict", `port ${port} (${what}) is busy: pick another with --${what}-port <n>`);
  }
  const { dir, created } = scaffoldWolf(o);
  console.log(`${created ? "created" : "using"} wolf "${o.wolf}" in ${dir}`);

  const base = { ...localChildEnv(env), ...(key && !o.subscription ? { ANTHROPIC_API_KEY: key } : {}), WOLFPACK_HOME: o.home };
  const api = `http://127.0.0.1:${o.wolfdPort}`;
  const kids: ChildProcess[] = [];
  let stopping = false;
  let exitCode = 0;
  const start = (name: string, args: string[], extra: NodeJS.ProcessEnv, cwd: string) => {
    const c = spawn(process.execPath, args, { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...base, ...extra } });
    pipe(name, c);
    kids.push(c);
    c.on("error", (e) => {
      console.error(`${name} failed to start: ${e.message}`);
      if (!stopping) {
        exitCode = 1;
        stop();
      }
    });
    c.on("exit", (code) => {
      if (!stopping) {
        console.error(`${name} exited (${code}); stopping`);
        exitCode = 1;
        stop();
      }
    });
    return c;
  };
  const killAll = (sig: NodeJS.Signals) =>
    kids.forEach((c) => {
      try {
        process.kill(-c.pid!, sig);
      } catch {
        /* gone */
      }
    });
  let done!: () => void;
  const finished = new Promise<void>((r) => (done = r));
  function stop() {
    if (stopping) return;
    stopping = true;
    killAll("SIGTERM");
    const t = setTimeout(() => {
      killAll("SIGKILL");
      done();
    }, 8000);
    let left = kids.filter((c) => c.exitCode === null && c.signalCode === null).length;
    if (!left) {
      clearTimeout(t);
      done();
    }
    kids.forEach((c) =>
      c.on("exit", () => {
        if (--left <= 0) {
          clearTimeout(t);
          done();
        }
      }),
    );
  }
  for (const sg of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(sg, stop);

  start(
    "wolfd",
    [wolfdBin, "--config", path.join(dir, "wolf.yaml"), "--port", String(o.wolfdPort)],
    { WOLFPACK_MODELS_FILE: path.join(dir, "models.json") },
    dir,
  );
  if (!(await waitHttp(`${api}/v1/wolves`, 60_000, () => stopping))) {
    stop();
    await finished;
    throw new CliError("not_ready", `wolfd did not answer on ${api} (see the [wolfd] log above)`);
  }
  // The shell serves the console UI and sends /v1 to wolfd; plain `next dev` would not proxy the API.
  const shell = path.join(root, "packages/devtools/src/preview/runtime-preview-shell.mjs");
  start("console", [shell, "dev", String(o.consolePort), path.join(root, "apps/console"), nextBin], { WOLFPACK_API_URL: api }, path.join(root, "apps/console"));
  if (!(await waitHttp(`http://127.0.0.1:${o.consolePort}/`, 120_000, () => stopping))) {
    stop();
    await finished;
    throw new CliError("not_ready", "the console did not start (see the [console] log above)");
  }
  console.log(`\nWolfpack is up. Open http://127.0.0.1:${o.consolePort} and talk to ${o.wolf}. Ctrl-C stops it.`);
  await finished;
  return exitCode;
}

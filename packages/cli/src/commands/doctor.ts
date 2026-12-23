/** `wolfpack doctor`: checks a clean machine can run a local pack and says how to fix what it can't (work-wolfpack-oi44X7Z). */
import { execFile } from "node:child_process";
import { existsSync, accessSync, constants, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { findRepoRoot, localPackPorts, portFree, readEnvKey } from "../core/local-pack.js";

const MIN_NODE = [22, 18] as const;

type CheckStatus = "pass" | "fail" | "warn";
export interface CheckResult {
  id: string;
  status: CheckStatus;
  message: string;
  fix?: string;
}

export interface DoctorDeps {
  platform: string;
  nodeVersion: string;
  env: Record<string, string | undefined>;
  /** Wolfpack home (honours WOLFPACK_HOME). */
  home: string;
  /** User home, for ~/.claude. */
  userHome: string;
  /** Repo root holding packages/. */
  repoRoot: string;
  /** Runs a command; resolves its exit code and first stdout line, or null when it can't start. */
  run: (cmd: string, args: string[]) => Promise<{ code: number; out: string } | null>;
  exists: (path: string) => boolean;
  readFile: (path: string) => string | undefined;
  /** True when the home dir exists or can be created, and is writable. */
  homeWritable: (dir: string) => boolean;
  /** True when nothing is listening on the port. */
  portFree: (port: number) => Promise<boolean>;
  /** True when the host answers over https within a short timeout. */
  reach: (url: string) => Promise<boolean>;
  /** The ports `wolfpack up` binds (same env overrides). */
  ports: { console: number; wolfd: number };
  /** Set when WOLFPACK_UP_*_PORT is not a valid port (`up` would refuse it). */
  portsError?: string;
}

const ok = (id: string, message: string): CheckResult => ({ id, status: "pass", message });
const bad = (id: string, message: string, fix: string, status: CheckStatus = "fail"): CheckResult => ({ id, status, message, fix });

/**
 * Claude Code's own login stores: CLAUDE_CODE_OAUTH_TOKEN, <CLAUDE_CONFIG_DIR or ~/.claude>/.credentials.json, and on macOS the
 * keychain item "Claude Code-credentials". These names are Claude Code's (nothing else in this repo reads them). The keychain probe
 * omits -w/-g so it prints attributes only and never prompts for access to the secret.
 */
async function hasSubscriptionLogin(d: DoctorDeps): Promise<boolean> {
  if (d.env.CLAUDE_CODE_OAUTH_TOKEN?.trim()) return true;
  if (d.exists(join(d.env.CLAUDE_CONFIG_DIR?.trim() || join(d.userHome, ".claude"), ".credentials.json"))) return true;
  return d.platform === "darwin" && (await d.run("security", ["find-generic-password", "-s", "Claude Code-credentials"]))?.code === 0;
}

export async function runDoctor(d: DoctorDeps): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  const [maj = 0, min = 0] = d.nodeVersion.replace(/^v/, "").split(".").map(Number);
  out.push(
    maj > MIN_NODE[0] || (maj === MIN_NODE[0] && min >= MIN_NODE[1])
      ? ok("node", `Node ${d.nodeVersion}`)
      : bad("node", `Node ${d.nodeVersion} is too old (need >= ${MIN_NODE.join(".")})`, "install Node 22.18 or newer: https://nodejs.org (or nvm install 22)"),
  );

  const pnpm = await d.run("pnpm", ["--version"]);
  out.push(pnpm?.code === 0 ? ok("pnpm", `pnpm ${pnpm.out}`) : bad("pnpm", "pnpm not found on PATH", "corepack enable (or npm i -g pnpm)"));

  const git = await d.run("git", ["--version"]);
  out.push(git?.code === 0 ? ok("git", git.out) : bad("git", "git not found on PATH", "xcode-select --install"));

  if (d.platform === "darwin") {
    const xc = await d.run("xcode-select", ["-p"]);
    out.push(
      xc?.code === 0 ? ok("xcode-clt", "Xcode Command Line Tools installed") : bad("xcode-clt", "Xcode Command Line Tools missing", "xcode-select --install"),
    );
  }

  const dists = ["packages/cli/dist/bin/wolfpack.js", "packages/wolfd/dist/bin/wolfd.js"];
  const missing = dists.filter((p) => !d.exists(join(d.repoRoot, p)));
  out.push(missing.length === 0 ? ok("built", "cli and wolfd are built") : bad("built", `not built: ${missing.join(", ")}`, "pnpm build"));
  // `up` starts the console with next from apps/console/node_modules.
  const next = "apps/console/node_modules/next/dist/bin/next";
  out.push(
    d.exists(join(d.repoRoot, next))
      ? ok("console", "console dependencies installed")
      : bad("console", `console not installed: ${next} is missing`, "pnpm install"),
  );

  const envFile = d.readFile(join(d.home, ".env")) ?? "";
  const fileKey = readEnvKey(envFile, "ANTHROPIC_API_KEY");
  if (d.env.ANTHROPIC_API_KEY?.trim() || fileKey) out.push(ok("credential", "ANTHROPIC_API_KEY set"));
  else if (await hasSubscriptionLogin(d)) {
    out.push(
      bad(
        "credential",
        "no API key; using Claude subscription (run `wolfpack up --subscription`)",
        `or add ANTHROPIC_API_KEY=... to ${join(d.home, ".env")}`,
        "warn",
      ),
    );
  } else
    out.push(bad("credential", "no API key yet: paste it in the console after `wolfpack up`", `add ANTHROPIC_API_KEY=... to ${join(d.home, ".env")}`, "warn"));

  out.push(
    d.homeWritable(d.home)
      ? ok("home", `${d.home} is writable`)
      : bad("home", `${d.home} is not writable`, `fix permissions, or set WOLFPACK_HOME to a writable directory`),
  );

  if (d.portsError) out.push(bad("ports", d.portsError, "unset WOLFPACK_UP_WOLFD_PORT / WOLFPACK_UP_CONSOLE_PORT, or set a port from 1 to 65535"));
  else
    for (const [name, port] of Object.entries(d.ports)) {
      out.push(
        (await d.portFree(port))
          ? ok(`port-${name}`, `port ${port} free (${name})`)
          : bad(`port-${name}`, `port ${port} is in use (${name})`, `stop what uses it: lsof -nP -iTCP:${port} -sTCP:LISTEN`),
      );
    }

  out.push(
    (await d.reach("https://api.anthropic.com"))
      ? ok("network", "api.anthropic.com reachable")
      : bad("network", "api.anthropic.com not reachable", "check your network, VPN or proxy; wolves need it to call models", "warn"),
  );
  return out;
}

const MARK = { pass: "✓", fail: "✗", warn: "!" } as const;
export function formatDoctor(results: CheckResult[]): string {
  return results.map((r) => `${MARK[r.status]} ${r.message}${r.fix ? `\n    fix: ${r.fix}` : ""}`).join("\n");
}
export const doctorExit = (results: CheckResult[]): number => (results.some((r) => r.status === "fail") ? 1 : 0);

export async function doctorCmd(opts: { json: boolean }, deps?: DoctorDeps, write: (s: string) => void = (s) => console.log(s)): Promise<number> {
  const results = await runDoctor(deps ?? (await realDeps()));
  const code = doctorExit(results);
  write(opts.json ? JSON.stringify({ ok: code === 0, checks: results }) : formatDoctor(results));
  return code;
}

async function realDeps(): Promise<DoctorDeps> {
  const c = await import("@wolfpack/client/node");
  const env = process.env;
  const home = c.packStateDir(env);
  let ports: Pick<DoctorDeps, "ports" | "portsError">;
  try {
    ports = { ports: localPackPorts(env) };
  } catch (e) {
    ports = { ports: { console: 0, wolfd: 0 }, portsError: (e as Error).message };
  }
  return {
    platform: process.platform,
    nodeVersion: process.versions.node,
    env,
    home,
    userHome: env.HOME ?? "",
    repoRoot: findRepoRoot(dirname(fileURLToPath(import.meta.url))),
    run: (cmd, args) =>
      new Promise((res) =>
        execFile(cmd, args, { timeout: 5000 }, (e, so) => {
          if (e && (e as NodeJS.ErrnoException).code === "ENOENT") return res(null);
          res({ code: e ? 1 : 0, out: String(so).split("\n")[0]!.trim() });
        }),
      ),
    exists: existsSync,
    readFile: (p) => {
      try {
        return readFileSync(p, "utf8");
      } catch {
        return undefined;
      }
    },
    homeWritable: (dir) => {
      try {
        mkdirSync(dir, { recursive: true });
        accessSync(dir, constants.W_OK);
        return true;
      } catch {
        return false;
      }
    },
    portFree,
    reach: async (url) => {
      try {
        await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(3000) });
        return true;
      } catch {
        return false;
      }
    },
    ...ports,
  };
}

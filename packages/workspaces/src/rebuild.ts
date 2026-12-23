// POSIX only: process groups are killed with process.kill(-pid). Not supported on Windows.
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { defaultInstallLimiter, locatePnpm, type InstallLimiter, type PnpmCommand } from "./install.js";
import { isValidBase, type WorkspaceManifest } from "./manifest.js";

export interface RebuildStepResult {
  name: string;
  ms: number;
  /** Exit code. 127 means the command could not be started (or pnpm was not found). null: killed by a signal. */
  code: number | null;
  timedOut: boolean;
  /** Time spent waiting for the install slot (not part of ms). Only install steps queue. */
  queueMs?: number;
}
export interface RebuildResult {
  ok: boolean;
  steps: RebuildStepResult[];
  cloneMs: number;
  checkoutMs: number;
  totalMs: number;
  /** Success only: ms from the start until the last setup step finished. Undefined on failure. */
  timeToUsableMs?: number;
  missingEnv: string[];
  warnings: string[];
  /** Set whenever ok is false ("aborted" for an abort). */
  error?: string;
  /** The clone could not be refreshed (fetch failed): not ready, the caller must not use it as current. */
  stale?: boolean;
  logPath?: string;
}
export type RebuildEvent =
  | { type: "clone"; reused: boolean; ms: number }
  | { type: "checkout"; base: string; ms: number }
  | { type: "step-start"; name: string; index: number }
  | { type: "step-end"; name: string; index: number; ms: number; code: number | null; timedOut: boolean }
  | { type: "warning"; message: string };

export interface RebuildOptions {
  manifest: WorkspaceManifest;
  targetDir: string;
  /** targetDir must resolve strictly under this directory. */
  workspacesRoot: string;
  /** Resolves a manifest env name to its value (the pack key store). */
  keyStore?: (name: string) => string | undefined;
  onEvent?: (e: RebuildEvent) => void;
  signal?: AbortSignal;
  /** Shared pnpm store dir; checked to be on the same device as targetDir. */
  storeDir?: string;
  /** Test seam for the device check (default fs.statSync). */
  stat?: (path: string) => { dev: number };
  /** Explicit pnpm to use (default: PATH, usual dirs, then corepack). */
  pnpmPath?: string;
  findPnpm?: () => PnpmCommand | null;
  limiter?: InstallLimiter;
  /** Replace the origin check (tests permit a local bare repo with this). */
  validateOrigin?: (origin: string) => boolean;
  /** GIT_ALLOW_PROTOCOL for every git call (default https:ssh:git). */
  gitAllowProtocol?: string;
  /** Reuse a clone even when its working tree has tracked changes. */
  force?: boolean;
  /** Max wait for an install slot (default 10 min); then ok:false "install queue timeout". */
  limiterWaitMs?: number;
}

export const CLONE_TIMEOUT_MS = 10 * 60_000;
export const FETCH_TIMEOUT_MS = 2 * 60_000;
const GIT_TIMEOUT_MS = 2 * 60_000;
const EXIT_GRACE_MS = 2000;
export const INSTALL_QUEUE_TIMEOUT_MS = 10 * 60_000;

/** https://, ssh://, git:// or git@host:path. Rejects ext::, file://, local paths, a leading "-" and a host starting with "-". */
export function validateOrigin(o: string): boolean {
  if (!o || o.startsWith("-") || /[\s\0]/.test(o)) return false;
  if (/^(?:https|ssh|git):\/\/(?:[^/@]*@)?[^/@-][^/@]*(?:\/\S*)?$/.test(o)) return true;
  return /^git@[A-Za-z0-9][\w.-]*:\S+$/.test(o);
}

interface Proc {
  code: number | null;
  timedOut: boolean;
  aborted: boolean;
  stdout: string;
  stderr: string;
}

/** No shell. Detached so the whole process group is killed on timeout, abort and every exit (reaps grandchildren). */
function runProc(
  argv: string[],
  o: { cwd: string; env: Record<string, string | undefined>; timeoutMs: number; signal?: AbortSignal; logFd?: number },
): Promise<Proc> {
  return new Promise((resolveP) => {
    const out: Proc = { code: null, timedOut: false, aborted: false, stdout: "", stderr: "" };
    if (o.signal?.aborted) {
      out.aborted = true;
      return resolveP(out);
    }
    const stdio: Array<"ignore" | "pipe" | number> = o.logFd !== undefined ? ["ignore", o.logFd, o.logFd] : ["ignore", "pipe", "pipe"];
    const child = spawn(argv[0]!, argv.slice(1), { cwd: o.cwd, env: o.env as NodeJS.ProcessEnv, shell: false, stdio, detached: true });
    const killGroup = () => {
      if (child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
          return;
        } catch {
          /* group gone */
        }
      }
      try {
        child.kill("SIGKILL");
      } catch {
        /* gone */
      }
    };
    child.stdout?.on("data", (d) => {
      out.stdout += d;
    });
    child.stderr?.on("data", (d) => {
      out.stderr += d;
    });
    const onAbort = () => {
      out.aborted = true;
      killGroup();
    };
    const timer = setTimeout(() => {
      out.timedOut = true;
      killGroup();
    }, o.timeoutMs);
    o.signal?.addEventListener("abort", onAbort, { once: true });
    let settled = false;
    const done = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      o.signal?.removeEventListener("abort", onAbort);
      killGroup();
      out.code = code;
      resolveP(out);
    };
    child.once("error", (e) => {
      out.stderr += e.message;
      done(127);
    });
    // Resolve shortly after exit even if something (a lingering ControlMaster) still holds the pipes open.
    child.once("exit", (code) => {
      setTimeout(() => done(code), EXIT_GRACE_MS).unref();
    });
    child.once("close", (code) => done(code));
  });
}

const nearestExisting = (p: string): string => {
  let d = p;
  while (!existsSync(d) && dirname(d) !== d) d = dirname(d);
  return d;
};

const ALLOWED_ENV = /^(?:PATH|HOME|LANG|TMPDIR|USER|SHELL|TERM|LC_.*)$/;

function baseEnv(extra?: RegExp): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(process.env)) if (ALLOWED_ENV.test(k) || extra?.test(k)) env[k] = v;
  return env;
}

/** realpath of the nearest existing ancestor, with the not-yet-existing tail re-appended. */
function realish(p: string): string {
  const base = nearestExisting(p);
  return join(realpathSync(base), relative(base, p));
}

/** Parse a pnpm invocation: pnpm's own args, and whether it is an install (install, i, -r install). */
function pnpmInvocation(argv: string[]): { args: string[]; install: boolean } | null {
  const first = basename(argv[0]!);
  let args: string[];
  if (first === "pnpm") args = argv.slice(1);
  else if (first === "corepack" && argv[1] === "pnpm") args = argv.slice(2);
  else return null;
  const valued = new Set(["--filter", "-F", "--dir", "-C"]);
  let i = 0;
  while (i < args.length && args[i]!.startsWith("-")) i += valued.has(args[i]!) ? 2 : 1;
  return { args, install: args[i] === "install" || args[i] === "i" };
}

function frozen(args: string[], onStrip: (flag: string) => void): string[] {
  const a = args.filter((x) => {
    const bad = x === "--no-frozen-lockfile" || x === "--frozen-lockfile=false";
    if (bad) onStrip(x);
    return !bad;
  });
  if (a.includes("--frozen-lockfile")) return a;
  const dd = a.indexOf("--");
  return dd >= 0 ? [...a.slice(0, dd), "--frozen-lockfile", ...a.slice(dd)] : [...a, "--frozen-lockfile"];
}

/** Clone (or reuse), check out the base, run each setup step. Never throws; failures are in the result. */
export async function rebuildWorkspace(o: RebuildOptions): Promise<RebuildResult> {
  const t0 = Date.now();
  const { manifest } = o;
  let targetDir = resolve(o.targetDir);
  const warnings: string[] = [];
  const warn = (message: string) => {
    warnings.push(message);
    o.onEvent?.({ type: "warning", message });
  };
  const result: RebuildResult = { ok: false, steps: [], cloneMs: 0, checkoutMs: 0, totalMs: 0, missingEnv: [], warnings };
  let logFd: number | undefined;
  const fail = (error: string, extra: Partial<RebuildResult> = {}): RebuildResult => {
    if (logFd !== undefined) {
      try {
        closeSync(logFd);
      } catch {
        /* ignore */
      }
    }
    result.totalMs = Date.now() - t0;
    result.ok = false;
    result.error = error;
    Object.assign(result, extra);
    return result;
  };

  let root = resolve(o.workspacesRoot);
  try {
    root = realish(root);
    targetDir = realish(targetDir);
  } catch {
    /* fall back to lexical paths */
  }
  if (!targetDir.startsWith(root + sep)) return fail(`targetDir ${targetDir} is not under the workspaces root ${root}`);
  if (!(o.validateOrigin ?? validateOrigin)(manifest.origin)) return fail("origin is not allowed (https://, ssh://, git:// or git@host:path only)");
  if (!isValidBase(manifest.base)) return fail("base is not a valid branch name");

  const gitEnv: Record<string, string | undefined> = {
    ...baseEnv(/^(?:GIT_.*|SSH_AUTH_SOCK)$/),
    GIT_TERMINAL_PROMPT: "0",
    GIT_EDITOR: "true",
    GIT_ALLOW_PROTOCOL: o.gitAllowProtocol ?? "https:ssh:git",
  };
  const git = (cwd: string, args: string[], timeoutMs = GIT_TIMEOUT_MS) =>
    runProc(["git", ...args], { cwd, env: gitEnv, timeoutMs, ...(o.signal ? { signal: o.signal } : {}) });
  const gitFail = (what: string, r: Proc) => (r.aborted ? "aborted" : r.timedOut ? `${what} timed out` : `${what} failed: ${r.stderr.trim()}`);

  // Clone, or reuse an existing clone.
  const c0 = Date.now();
  const reused = existsSync(join(targetDir, ".git"));
  if (reused) {
    const url = await git(targetDir, ["remote", "get-url", "origin"]);
    if (url.aborted) return fail("aborted");
    if (url.code !== 0 || url.stdout.trim() !== manifest.origin)
      return fail(`existing clone's origin (${url.stdout.trim() || "none"}) does not match the manifest origin`);
    if (!o.force) {
      const st = await git(targetDir, ["status", "--porcelain", "--untracked-files=no"]);
      if (st.aborted) return fail("aborted");
      if (st.code !== 0 || st.stdout.trim()) return fail("existing clone has uncommitted changes (pass force to reuse it)");
    }
    const f = await git(targetDir, ["fetch", "--prune", "origin"], FETCH_TIMEOUT_MS);
    if (f.code !== 0) return fail(gitFail("fetch", f), { stale: !f.aborted, cloneMs: Date.now() - c0 });
  } else {
    if (existsSync(targetDir) && readdirSync(targetDir).length > 0) return fail(`${targetDir} exists and is not a clone`);
    const parent = dirname(targetDir);
    mkdirSync(parent, { recursive: true });
    const tmp = `${targetDir}.clone-${process.pid}-${Date.now()}`;
    const r = await git(parent, ["clone", "--quiet", "--", manifest.origin, tmp], CLONE_TIMEOUT_MS);
    if (r.code !== 0) {
      rmSync(tmp, { recursive: true, force: true });
      return fail(gitFail("clone", r), { cloneMs: Date.now() - c0 });
    }
    try {
      renameSync(tmp, targetDir);
    } catch (e) {
      rmSync(tmp, { recursive: true, force: true });
      return fail(`could not move the clone into place: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  result.cloneMs = Date.now() - c0;
  o.onEvent?.({ type: "clone", reused, ms: result.cloneMs });

  // Check out the base (refs/ forms), then fast-forward only.
  const k0 = Date.now();
  const remoteRef = `refs/remotes/origin/${manifest.base}`;
  const has = await git(targetDir, ["rev-parse", "--verify", "--quiet", `refs/heads/${manifest.base}`]);
  const co =
    has.code === 0
      ? await git(targetDir, ["checkout", "--quiet", manifest.base, "--"])
      : await git(targetDir, ["checkout", "--quiet", "--track", "-b", manifest.base, remoteRef]);
  if (co.code !== 0) return fail(gitFail(`checkout ${manifest.base}`, co), { checkoutMs: Date.now() - k0 });
  if (reused) {
    const m = await git(targetDir, ["merge", "--ff-only", "--quiet", remoteRef, "--"]);
    if (m.code !== 0)
      return fail(m.aborted ? "aborted" : `${manifest.base} cannot fast-forward to origin (diverged): ${m.stderr.trim()}`, { checkoutMs: Date.now() - k0 });
  }
  result.checkoutMs = Date.now() - k0;
  o.onEvent?.({ type: "checkout", base: manifest.base, ms: result.checkoutMs });

  // Child env: an allowlist, plus what we set, plus the manifest's declared names from the key store.
  const env = baseEnv();
  for (const name of manifest.env) {
    const v = o.keyStore?.(name);
    if (v === undefined) {
      result.missingEnv.push(name);
      warn(`missing env key ${name}`);
    } else env[name] = v;
  }
  env.CI = "true"; // pnpm refuses to prompt without a TTY
  env.npm_config_package_import_method = "auto"; // clone, hardlink, copy: per platform
  if (o.storeDir) {
    env.npm_config_store_dir = o.storeDir;
    const stat = o.stat ?? ((p: string) => statSync(p));
    try {
      if (stat(nearestExisting(o.storeDir)).dev !== stat(nearestExisting(targetDir)).dev)
        warn(`pnpm store ${o.storeDir} is on a different filesystem from ${targetDir}; installs will copy instead of linking`);
    } catch {
      /* unreadable: skip the check */
    }
  }

  // Log inside .git (never tracked), 0600, truncated per run.
  const logPath = join(targetDir, ".git", "wolfpack-rebuild.log");
  logFd = openSync(logPath, "w", 0o600);
  result.logPath = logPath;
  let pnpm: PnpmCommand | null | undefined;
  for (const [i, step] of manifest.setup.entries()) {
    if (o.signal?.aborted) return fail("aborted");
    const name = step.name ?? step.run.join(" ");
    const s0 = Date.now();
    o.onEvent?.({ type: "step-start", name, index: i });
    let argv = step.run;
    let gated = false;
    let queueMs = 0;
    const inv = pnpmInvocation(step.run);
    if (inv) {
      gated = inv.install;
      if (pnpm === undefined) {
        try {
          pnpm = o.pnpmPath ? { command: o.pnpmPath, args: [] } : (o.findPnpm ?? (() => locatePnpm()))();
        } catch {
          pnpm = null;
        }
      }
      if (!pnpm) {
        const ms = Date.now() - s0;
        result.steps.push({ name, ms, code: 127, timedOut: false });
        o.onEvent?.({ type: "step-end", name, index: i, ms, code: 127, timedOut: false });
        return fail("pnpm not found on PATH, in the usual install dirs or via corepack; install pnpm or pass pnpmPath");
      }
      argv = [
        pnpm.command,
        ...pnpm.args,
        ...(inv.install
          ? frozen(inv.args, (f) => {
              const m = `removed ${f} from install step ${name}: installs are always frozen`;
              warn(m);
              writeSync(logFd!, `# ${m}\n`);
            })
          : inv.args),
      ];
    }
    writeSync(logFd, `$ ${argv.join(" ")}\n`);
    let release: (() => void) | undefined;
    if (gated) {
      const q0 = Date.now();
      const ac = new AbortController();
      let queueTimedOut = false;
      const onAbort = () => ac.abort();
      o.signal?.addEventListener("abort", onAbort, { once: true });
      const qt = setTimeout(() => {
        queueTimedOut = true;
        ac.abort();
      }, o.limiterWaitMs ?? INSTALL_QUEUE_TIMEOUT_MS);
      try {
        release = await (o.limiter ?? defaultInstallLimiter).acquire(ac.signal);
      } catch {
        return fail(queueTimedOut ? "install queue timeout" : "aborted");
      } finally {
        clearTimeout(qt);
        o.signal?.removeEventListener("abort", onAbort);
      }
      queueMs = Date.now() - q0;
    }
    const r0 = Date.now();
    let exit: Proc;
    try {
      exit = await runProc(argv, { cwd: targetDir, env, timeoutMs: step.timeoutSec * 1000, logFd, ...(o.signal ? { signal: o.signal } : {}) });
    } finally {
      release?.();
    }
    const ms = Date.now() - r0;
    result.steps.push({ name, ms, code: exit.code, timedOut: exit.timedOut, ...(queueMs ? { queueMs } : {}) });
    o.onEvent?.({ type: "step-end", name, index: i, ms, code: exit.code, timedOut: exit.timedOut });
    if (exit.aborted) return fail("aborted");
    if (exit.code !== 0) return fail(exit.timedOut ? `step ${name} timed out` : `step ${name} exited ${exit.code}`);
  }
  closeSync(logFd);
  result.ok = true;
  result.totalMs = Date.now() - t0;
  result.timeToUsableMs = result.totalMs;
  return result;
}

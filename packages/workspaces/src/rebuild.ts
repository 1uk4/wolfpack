import { spawn } from "node:child_process";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { git } from "./git.js";
import { defaultInstallLimiter, installEnv, locatePnpm, type InstallLimiter, type PnpmCommand } from "./install.js";
import type { WorkspaceManifest } from "./manifest.js";

export interface RebuildStepResult { name: string; ms: number; code: number | null; timedOut: boolean }
export interface RebuildResult {
  ok: boolean;
  steps: RebuildStepResult[];
  cloneMs: number;
  checkoutMs: number;
  totalMs: number;
  /** Elapsed ms from start until the last step finished (or the failure point). */
  timeToUsableMs: number;
  missingEnv: string[];
  warnings: string[];
  /** Why ok is false when no step failed (clone/checkout/pnpm). */
  error?: string;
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
}

const nearestExisting = (p: string): string => { let d = p; while (!existsSync(d) && dirname(d) !== d) d = dirname(d); return d; };

function runStep(argv: string[], cwd: string, env: Record<string, string | undefined>, timeoutMs: number, logPath: string, signal?: AbortSignal): Promise<{ code: number | null; timedOut: boolean }> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve({ code: null, timedOut: false });
    const fd = openSync(logPath, "a");
    let timedOut = false;
    let settled = false;
    const child = spawn(argv[0]!, argv.slice(1), { cwd, env: env as NodeJS.ProcessEnv, shell: false, stdio: ["ignore", fd, fd], detached: true });
    const kill = () => { if (child.pid) { try { process.kill(-child.pid, "SIGKILL"); return; } catch { /* fall through */ } } child.kill("SIGKILL"); };
    const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
    signal?.addEventListener("abort", kill, { once: true });
    const done = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", kill);
      closeSync(fd);
      resolve({ code, timedOut });
    };
    child.once("error", (e) => { appendFileSync(logPath, `spawn error: ${e.message}\n`); done(127); });
    child.once("close", (code) => done(code));
  });
}

/** Clone (or reuse), check out the base, run each setup step. Never throws; failures are in the result. */
export async function rebuildWorkspace(o: RebuildOptions): Promise<RebuildResult> {
  const t0 = Date.now();
  const { manifest, targetDir } = o;
  const warnings: string[] = [];
  const warn = (message: string) => { warnings.push(message); o.onEvent?.({ type: "warning", message }); };
  const result: RebuildResult = { ok: false, steps: [], cloneMs: 0, checkoutMs: 0, totalMs: 0, timeToUsableMs: 0, missingEnv: [], warnings };
  const finish = (error?: string): RebuildResult => {
    result.totalMs = Date.now() - t0;
    result.timeToUsableMs = result.totalMs;
    if (error) result.error = error;
    return result;
  };

  // Clone, or reuse an existing clone.
  const c0 = Date.now();
  const reused = existsSync(join(targetDir, ".git"));
  if (reused) {
    const f = await git(targetDir, ["fetch", "--prune", "origin"]);
    if (f.code !== 0) warn(`fetch failed, using the existing clone: ${f.stderr.trim()}`);
  } else {
    mkdirSync(dirname(targetDir), { recursive: true });
    const r = await git(dirname(targetDir), ["clone", "--quiet", manifest.origin, targetDir]);
    if (r.code !== 0) { result.cloneMs = Date.now() - c0; return finish(`clone failed: ${r.stderr.trim()}`); }
  }
  result.cloneMs = Date.now() - c0;
  o.onEvent?.({ type: "clone", reused, ms: result.cloneMs });

  // Check out the base.
  const k0 = Date.now();
  const co = await git(targetDir, ["checkout", "--quiet", manifest.base]);
  if (co.code !== 0) { result.checkoutMs = Date.now() - k0; return finish(`checkout ${manifest.base} failed: ${co.stderr.trim()}`); }
  if (reused) await git(targetDir, ["merge", "--ff-only", "--quiet", `origin/${manifest.base}`]);
  result.checkoutMs = Date.now() - k0;
  o.onEvent?.({ type: "checkout", base: manifest.base, ms: result.checkoutMs });

  // Environment from the key store, by name.
  const env = installEnv();
  for (const name of manifest.env) {
    const v = o.keyStore?.(name);
    if (v === undefined) { result.missingEnv.push(name); warn(`missing env key ${name}`); } else env[name] = v;
  }
  // pnpm: pick the import method per platform (auto = clone, hardlink, copy) and keep the store on this device.
  env.npm_config_package_import_method = "auto";
  if (o.storeDir) {
    env.npm_config_store_dir = o.storeDir;
    const stat = o.stat ?? ((p: string) => statSync(p));
    try {
      if (stat(nearestExisting(o.storeDir)).dev !== stat(nearestExisting(targetDir)).dev) warn(`pnpm store ${o.storeDir} is on a different filesystem from ${targetDir}; installs will copy instead of linking`);
    } catch { /* unreadable: skip the check */ }
  }

  const logPath = join(targetDir, ".wolfpack", "rebuild.log");
  mkdirSync(dirname(logPath), { recursive: true });
  let pnpm: PnpmCommand | null | undefined;
  for (const [i, step] of manifest.setup.entries()) {
    const name = step.name ?? step.run.join(" ");
    const s0 = Date.now();
    o.onEvent?.({ type: "step-start", name, index: i });
    const isPnpm = basename(step.run[0]!) === "pnpm";
    let argv = step.run;
    if (isPnpm) {
      if (pnpm === undefined) {
        try { pnpm = o.pnpmPath ? { command: o.pnpmPath, args: [] } : (o.findPnpm ?? (() => locatePnpm()))(); } catch { pnpm = null; }
      }
      if (!pnpm) {
        result.steps.push({ name, ms: Date.now() - s0, code: 127, timedOut: false });
        o.onEvent?.({ type: "step-end", name, index: i, ms: Date.now() - s0, code: 127, timedOut: false });
        return finish("pnpm not found on PATH, in the usual install dirs or via corepack; install pnpm or pass pnpmPath");
      }
      argv = [pnpm.command, ...pnpm.args, ...step.run.slice(1)];
    }
    appendFileSync(logPath, `$ ${argv.join(" ")}\n`);
    let release: (() => void) | undefined;
    if (isPnpm && step.run[1] === "install") {
      try { release = await (o.limiter ?? defaultInstallLimiter).acquire(o.signal); } catch { return finish("aborted"); }
    }
    let exit: { code: number | null; timedOut: boolean };
    try { exit = await runStep(argv, targetDir, env, step.timeoutSec * 1000, logPath, o.signal); } finally { release?.(); }
    const ms = Date.now() - s0;
    result.steps.push({ name, ms, code: exit.code, timedOut: exit.timedOut });
    o.onEvent?.({ type: "step-end", name, index: i, ms, code: exit.code, timedOut: exit.timedOut });
    if (exit.code !== 0) return finish();
  }
  result.ok = true;
  return finish();
}

/**
 * The root side of the one update path on a server (deploy/update/wolfpack-update@.service). workerd (an unprivileged user) writes a strict request
 * file and starts `wolfpack-update@run.service` through polkit; THIS runs as root in that oneshot: it parses the request (never executes it), runs the
 * bundle updater with the systemd-system adapter, and runs the watchdog inline (the oneshot is its own cgroup, so the restarts cannot kill it).
 * Order and health: adapters.ts systemdSystemAdapter, watchdog.ts. Everything is one after another (one CPU).
 */
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readMachineChannel } from "@wolfpack/client/node";
import { DEFAULT_MAIN_MANIFEST_URL, DEFAULT_MANIFEST_URL } from "@wolfpack/client/runtime";
import { rootUpdateUnit, systemdSystemAdapter, type ServiceAdapter } from "./adapters.js";
import { UpdateError, allowedManifestOverride, inspectTar, sha256File, unpack } from "./bundle.js";
import { bundleVersionOf, safeVersion, switchTo, versionsDir } from "./layout.js";
import { takeUpdateRequest } from "./request.js";
import { readStatus, writeStatus } from "./status.js";
import { createUpdater, type Channel } from "./updater.js";
import { writeWatchdog, type WatchdogConfig } from "./watchdog.js";

export interface RootUpdateOptions {
  instance: "run" | "rollback";
  dryRun: boolean;
  root: string;
  /** workerd-wolves' state dir: where the request file is. */
  stateDir: string;
  workerdPort: number;
  /** hubd's address, from its root-owned env file. */
  hubd: { host: string; port: number };
  /** From WOLFPACK_UPDATE_MANIFEST_URL in the root-owned update env file ONLY (never from the request): a test serves manifests from loopback. */
  manifestUrlOverride?: string;
  adapter?: ServiceAdapter;
  /** Environment the machine's subscription file is located from (WOLFPACK_SUBSCRIPTION_FILE). Default: process.env. */
  env?: Record<string, string | undefined>;
  /** Seed only: stands in for the request file. */
  requestOverride?: { force: boolean; clearFailed: boolean };
  /** Whether a wolfd unit runs (or is enabled) now. Default: systemctl is-active / is-enabled. */
  unitWasActive?: (unit: string) => Promise<boolean>;
  /** Runs the watchdog (tests). Default: the watchdog script as a child of this oneshot. */
  watchdog?: (cfg: WatchdogConfig) => Promise<{ code: number | null; signal: string | null; error?: string }>;
  settleMs?: number;
  healthTimeoutMs?: number;
  log?: (m: string) => void;
}

const defaultWasActive = (unit: string): Promise<boolean> =>
  new Promise((resolve) =>
    execFile("systemctl", ["is-active", unit], { timeout: 10_000 }, (e, out) => {
      if (!e && String(out).trim() === "active") return resolve(true);
      execFile("systemctl", ["is-enabled", unit], { timeout: 10_000 }, (e2) => resolve(!e2));
    }),
  );

/** 0 = healthy (or a finished dry run), 2 = rolled back, 1 = anything else. */
export async function runRootUpdate(o: RootUpdateOptions): Promise<number> {
  const log = o.log ?? ((m: string) => console.log(m));
  const adapter = o.adapter ?? systemdSystemAdapter();
  let channel: Channel = "stable";
  let source = "request";
  let force = false;
  let clearFailed = false;
  // No request (a plain run, a replayed start, a dry run) and the seed: the machine's own channel, from its subscription file ("stable" only when absent).
  const fromSubscription = (): boolean => {
    const c = readMachineChannel(o.env ?? process.env);
    if (!c) {
      log("refusing to update: the machine's subscription file cannot be read");
      return false;
    }
    channel = c;
    source = "subscription file";
    return true;
  };
  if (o.requestOverride) {
    ({ force, clearFailed } = o.requestOverride);
    if (!fromSubscription()) return 1;
  } else if (o.instance === "run") {
    // workerd's request: read once, never followed through a link, unlinked at once. No file = a replayed start = a plain run.
    let uid: number | undefined;
    try {
      uid = statSync(o.stateDir).uid;
    } catch {
      /* no state dir: nothing to check against */
    }
    const r = takeUpdateRequest(o.stateDir, uid);
    if (!r.ok) {
      log(`refusing the update request: ${r.error}`);
      return 1;
    }
    ({ force, clearFailed } = r.request);
    if (r.missing) {
      log("no update request: a plain run (no force, no clear-failed)");
      if (!fromSubscription()) return 1;
    } else channel = r.request.channel;
  }
  if (o.instance !== "rollback") log(`channel ${channel} (${source})`);
  const wasActive = o.unitWasActive ?? defaultWasActive;
  const spawnWatchdog = (full: WatchdogConfig): Promise<{ code: number | null; signal: string | null; error?: string }> => {
    let argv: string[];
    try {
      argv = writeWatchdog(full, String(Date.now()));
    } catch (e) {
      return Promise.resolve({ code: null, signal: null, error: `could not write the watchdog (${(e as Error).message})` });
    }
    return new Promise((resolve) => {
      const child = spawn(argv[0]!, argv.slice(1), { stdio: "inherit" });
      child.on("error", (e) => resolve({ code: null, signal: null, error: `could not start the watchdog: ${e.message}` }));
      child.on("exit", (code, signal) => resolve({ code, signal }));
    });
  };
  const launch = async (cfg: WatchdogConfig): Promise<{ ok: true } | { ok: false; error: string }> => {
    // Only wolves that run now (or are enabled) are restarted; a stopped wolfd is never started by an update.
    const keep = new Set<string>();
    for (const u of cfg.units) if (!u.startsWith("wolfd@") || (await wasActive(u))) keep.add(u);
    const units = cfg.units.filter((u) => keep.has(u));
    const restart = cfg.restart.filter((c) => keep.has(c.args[c.args.length - 1]!));
    const full: WatchdogConfig = {
      ...cfg,
      units,
      restart,
      extra: {
        http: [
          { host: o.hubd.host, port: o.hubd.port, path: "/healthz" },
          { host: o.hubd.host, port: o.hubd.port, path: "/", contains: "<" }, // the console index is served
        ],
        sockets: units.filter((u) => u.startsWith("wolfd@")).map((u) => `/run/wolfd-${u.slice(6, -".service".length)}/serve.sock`),
      },
    };
    const res = o.watchdog ? await o.watchdog(full) : await spawnWatchdog(full);
    if (res.error) return { ok: false, error: res.error };
    const st = readStatus(o.root);
    const terminal = st?.state === "healthy" || st?.state === "rolled-back" || st?.state === "failed";
    if (res.code === 0 && !res.signal && terminal) return { ok: true };
    // A watchdog that died, was killed or exited non-zero: the verdict is unknown. Go back to the old version through the same watchdog, then fail.
    log(`the update watchdog ended abnormally (exit ${res.code}, signal ${res.signal}); going back to ${cfg.from ?? "nothing"}`);
    if (!cfg.from) {
      writeStatus(o.root, {
        state: "failed",
        step: null,
        errorCode: "watchdog-lost",
        error: "the update watchdog ended abnormally and there is no previous version",
      });
      return { ok: true };
    }
    switchTo(o.root, cfg.from);
    writeStatus(o.root, { state: "restarting", to: cfg.from, from: cfg.to, step: "going back after the watchdog ended abnormally" });
    const back = o.watchdog ? await o.watchdog({ ...full, to: cfg.from, from: null }) : await spawnWatchdog({ ...full, to: cfg.from, from: null });
    const st2 = readStatus(o.root);
    if (st2?.state === "healthy")
      writeStatus(o.root, {
        state: "rolled-back",
        rolledBack: true,
        step: null,
        errorCode: "watchdog-lost",
        error: `the update watchdog ended abnormally; went back to ${cfg.from}`,
      });
    else if (back.error || st2?.state !== "failed")
      writeStatus(o.root, {
        state: "failed",
        rolledBack: true,
        step: null,
        errorCode: "rollback-unhealthy",
        error: "the update watchdog ended abnormally and the previous version is not confirmed healthy",
      });
    return { ok: true };
  };
  const updater = createUpdater({
    root: o.root,
    adapter,
    manifestUrl: (c) => o.manifestUrlOverride ?? (c === "main" ? DEFAULT_MAIN_MANIFEST_URL : DEFAULT_MANIFEST_URL),
    subscription: () => ({ channel, mode: "button", runtime: "bundle" }),
    ownDir: existsSync(path.join(o.root, "wolfpack")) ? path.join(o.root, "wolfpack") : versionsDir(o.root), // a first install has no link yet
    host: "127.0.0.1",
    port: o.workerdPort,
    launch,
    dryRun: o.dryRun,
    ...(o.settleMs !== undefined ? { settleMs: o.settleMs } : {}),
    ...(o.healthTimeoutMs !== undefined ? { healthTimeoutMs: o.healthTimeoutMs } : {}),
    // workerd checked every wolf was idle (or force) before it wrote the request; the oneshot only switches, restarts and checks health.
    log,
  });
  mkdirSync(versionsDir(o.root), { recursive: true });
  updater.init();
  const r = o.instance === "rollback" ? updater.rollback() : updater.run({ force, clearFailed, trigger: "button" }); // no channel arg: the oneshot never takes an explicit channel switch (a downgrade);
  if (!r.ok) {
    log(`${rootUpdateUnit(o.instance)}: ${r.message}`);
    return 1;
  }
  await updater.done();
  const st = readStatus(o.root);
  log(`update: ${st?.state ?? "unknown"}${st?.error ? ` (${st.error})` : ""}`);
  return st?.state === "healthy" || st?.state === "idle" ? 0 : st?.state === "rolled-back" ? 2 : 1;
}

/**
 * First install on a host that has no `<root>/wolfpack` yet: puts one verified bundle in `<root>/versions/<v>` and points the link at it. Nothing is
 * restarted. From the channel (download + verify as an update does), or from a local file whose sha256 is checked here (an offline seed).
 */
export async function seedRoot(o: RootUpdateOptions & { file?: { path: string; sha256: string } }): Promise<number> {
  const log = o.log ?? ((m: string) => console.log(m));
  try {
    if (!o.file) {
      const code = await runRootUpdate({
        ...o,
        instance: "run",
        dryRun: true,
        stateDir: o.stateDir,
        requestOverride: { force: true, clearFailed: true },
      });
      if (code !== 0) return code;
      const to = readStatus(o.root)?.to;
      if (!to || !safeVersion(to))
        throw new UpdateError("manifest", "the channel manifest has no bundle, so there is nothing to install; try again after the release finishes");
      switchTo(o.root, to);
      log(`seeded ${to} from the channel`);
      return 0;
    }
    const got = await sha256File(o.file.path);
    if (got !== o.file.sha256.toLowerCase()) throw new UpdateError("sha256", "the bundle file does not match --sha256");
    await inspectTar(o.file.path);
    const tmp = mkdtempSync(path.join(tmpdir(), "seed-"));
    let version: string | null = null;
    try {
      await new Promise<void>((res, rej) => execFile("tar", ["-xzf", o.file!.path, "-C", tmp, "--no-same-owner"], (e) => (e ? rej(e) : res())));
      const top = readdirSync(tmp);
      const dir = top.length === 1 && statSync(path.join(tmp, top[0]!)).isDirectory() ? path.join(tmp, top[0]!) : tmp;
      version = bundleVersionOf(dir);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
    if (!version || !safeVersion(version)) throw new UpdateError("version", "the bundle has no usable versions.json");
    await unpack(o.file.path, versionsDir(o.root), version, version, statSync(o.file.path).size);
    switchTo(o.root, version);
    log(`seeded ${version} from ${o.file.path}`);
    return 0;
  } catch (e) {
    log(`seed failed: ${(e as Error).message}`);
    return 1;
  }
}

const WOLF_ENV_LINE = /^\s*([A-Z_][A-Z0-9_]*)=(.*)$/;
/** Reads KEY=VALUE lines from a root-owned env file (systemd's own EnvironmentFile has already been applied to the oneshot's env; this is for hubd's file). */
function readEnvFile(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    for (const l of readFileSync(file, "utf8").split("\n")) {
      const m = WOLF_ENV_LINE.exec(l);
      if (m) out[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
    }
  } catch {
    /* none */
  }
  return out;
}

/** The oneshot's entry (deploy/update/updater-root.mjs calls it): `main(["run"|"rollback", "--dry-run"?], env)`. */
export async function main(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const instance = argv[0];
  if (instance !== "run" && instance !== "rollback" && instance !== "seed") {
    console.error("usage: updater-root run|rollback [--dry-run] | seed [--file F --sha256 H]");
    return 64;
  }
  const hub = readEnvFile(env.HUBD_ENV_FILE || "/etc/wolfpack/hubd.env");
  const hubPort = Number(hub.HUBD_PORT);
  const wd = readEnvFile(env.WORKERD_ENV_FILE || "/etc/wolfpack/workerd-wolves.env");
  const wdPort = Number(wd.WORKERD_PORT);
  if (!Number.isInteger(hubPort) || !Number.isInteger(wdPort)) {
    console.error("cannot read HUBD_PORT / WORKERD_PORT from the root env files");
    return 1;
  }
  if (env.WOLFPACK_UPDATE_MANIFEST_URL && !allowedManifestOverride(env.WOLFPACK_UPDATE_MANIFEST_URL)) {
    console.error("WOLFPACK_UPDATE_MANIFEST_URL must be a loopback http URL or an https github.com URL");
    return 1;
  }
  const arg = (k: string) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : undefined);
  const base: RootUpdateOptions = {
    instance: instance === "seed" ? "run" : instance,
    dryRun: argv.includes("--dry-run"),
    root: env.WOLFPACK_INSTALL_ROOT?.trim() || env.WOLFPACK_HOME || "/opt/wolfpack",
    stateDir: env.WORKERD_CONFIG_DIR || "/var/lib/workerd-wolves",
    workerdPort: wdPort,
    hubd: { host: hub.HUBD_HOST || "127.0.0.1", port: hubPort },
    env,
    ...(env.WOLFPACK_UPDATE_MANIFEST_URL ? { manifestUrlOverride: env.WOLFPACK_UPDATE_MANIFEST_URL } : {}),
  };
  if (instance !== "seed") return runRootUpdate(base);
  const f = arg("--file");
  const h = arg("--sha256");
  if (f && !(h && /^[0-9a-fA-F]{64}$/.test(h))) {
    console.error("--file needs --sha256 <64 hex>");
    return 64;
  }
  return seedRoot({ ...base, ...(f && h ? { file: { path: f, sha256: h } } : {}) });
}

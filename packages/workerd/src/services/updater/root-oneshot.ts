/**
 * The root side of the one update path on a server (deploy/update/wolfpack-update@.service). workerd (an unprivileged user) writes a strict request
 * file and starts `wolfpack-update@run.service` through polkit; THIS runs as root in that oneshot: it parses the request (never executes it), runs the
 * bundle updater with the systemd-system adapter, and runs the watchdog inline (the oneshot is its own cgroup, so the restarts cannot kill it).
 * Order and health: adapters.ts systemdSystemAdapter, watchdog.ts. Everything is one after another (one CPU).
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { DEFAULT_MAIN_MANIFEST_URL, DEFAULT_MANIFEST_URL } from "@wolfpack/client/runtime";
import { rootUpdateUnit, systemdSystemAdapter, type ServiceAdapter } from "./adapters.js";
import { parseUpdateRequest, REQUEST_FILE } from "./request.js";
import { readStatus } from "./status.js";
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
  settleMs?: number;
  healthTimeoutMs?: number;
  log?: (m: string) => void;
}

/** 0 = healthy (or a finished dry run), 2 = rolled back, 1 = anything else. */
export async function runRootUpdate(o: RootUpdateOptions): Promise<number> {
  const log = o.log ?? ((m: string) => console.log(m));
  const adapter = o.adapter ?? systemdSystemAdapter();
  let channel: Channel = "stable";
  let force = false;
  let clearFailed = false;
  if (o.instance === "run") {
    let text = "";
    try {
      text = readFileSync(path.join(o.stateDir, REQUEST_FILE), "utf8");
    } catch {
      log(`no update request at ${path.join(o.stateDir, REQUEST_FILE)}`);
      return 1;
    }
    const r = parseUpdateRequest(text);
    if (!r.ok) {
      log(`refusing the update request: ${r.error}`);
      return 1;
    }
    ({ channel, force, clearFailed } = r.request);
  }
  const launch = (cfg: WatchdogConfig): Promise<{ ok: true } | { ok: false; error: string }> => {
    const units = cfg.units;
    const full: WatchdogConfig = {
      ...cfg,
      extra: {
        http: [
          { host: o.hubd.host, port: o.hubd.port, path: "/healthz" },
          { host: o.hubd.host, port: o.hubd.port, path: "/", contains: "<" }, // the console index is served
        ],
        sockets: units.filter((u) => u.startsWith("wolfd@")).map((u) => `/run/wolfd-${u.slice(6, -".service".length)}/serve.sock`),
      },
    };
    let argv: string[];
    try {
      argv = writeWatchdog(full, String(Date.now()));
    } catch (e) {
      return Promise.resolve({ ok: false, error: `could not write the watchdog (${(e as Error).message})` });
    }
    return new Promise((resolve) => {
      const child = spawn(argv[0]!, argv.slice(1), { stdio: "inherit" });
      child.on("error", (e) => resolve({ ok: false, error: `could not start the watchdog: ${e.message}` }));
      child.on("exit", () => resolve({ ok: true })); // the verdict is in status.json
    });
  };
  const updater = createUpdater({
    root: o.root,
    adapter,
    manifestUrl: (c) => o.manifestUrlOverride ?? (c === "main" ? DEFAULT_MAIN_MANIFEST_URL : DEFAULT_MANIFEST_URL),
    subscription: () => ({ channel, mode: "button", runtime: "bundle" }),
    ownDir: path.join(o.root, "wolfpack"),
    host: "127.0.0.1",
    port: o.workerdPort,
    launch,
    dryRun: o.dryRun,
    ...(o.settleMs !== undefined ? { settleMs: o.settleMs } : {}),
    ...(o.healthTimeoutMs !== undefined ? { healthTimeoutMs: o.healthTimeoutMs } : {}),
    // workerd checked every wolf was idle (or force) before it wrote the request; the oneshot only switches, restarts and checks health.
    log,
  });
  updater.init();
  const r = o.instance === "rollback" ? updater.rollback() : updater.run({ channel, force: true, clearFailed, trigger: "button" });
  if (!r.ok) {
    log(`${rootUpdateUnit(o.instance)}: ${r.message}`);
    return 1;
  }
  await updater.done();
  const st = readStatus(o.root);
  log(`update: ${st?.state ?? "unknown"}${st?.error ? ` (${st.error})` : ""}`);
  return st?.state === "healthy" || st?.state === "idle" ? 0 : st?.state === "rolled-back" ? 2 : 1;
}

const WOLF_ENV_LINE = /^\s*([A-Z_][A-Z0-9_]*)=(.*)$/;
/** Reads KEY=VALUE lines from a root-owned env file (systemd's own EnvironmentFile has already been applied to the oneshot's env; this is for hubd's file). */
export function readEnvFile(file: string): Record<string, string> {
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

/** The test override is a loopback http URL or an https github.com URL; anything else is ignored with a refusal. */
export function allowedManifestOverride(u: string): boolean {
  try {
    const x = new URL(u);
    return (x.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(x.hostname)) || (x.protocol === "https:" && x.hostname === "github.com");
  } catch {
    return false;
  }
}

/** The oneshot's entry (deploy/update/updater-root.mjs calls it): `main(["run"|"rollback", "--dry-run"?], env)`. */
export async function main(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const instance = argv[0];
  if (instance !== "run" && instance !== "rollback") {
    console.error("usage: updater-root run|rollback [--dry-run]");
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
  return runRootUpdate({
    instance,
    dryRun: argv.includes("--dry-run"),
    root: env.WOLFPACK_HOME || "/opt/wolfpack",
    stateDir: env.WORKERD_STATE_DIR || "/var/lib/workerd-wolves",
    workerdPort: wdPort,
    hubd: { host: hub.HUBD_HOST || "127.0.0.1", port: hubPort },
    ...(env.WOLFPACK_UPDATE_MANIFEST_URL ? { manifestUrlOverride: env.WOLFPACK_UPDATE_MANIFEST_URL } : {}),
  });
}

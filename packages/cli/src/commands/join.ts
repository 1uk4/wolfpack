/**
 * `wolfpack join <hub> --code <code>` (work-wolfpack-1zmMg7c): turns this machine into a worker of an existing hub. No hub, no console.
 * Checks the hub is reachable, redeems the pairing code with the bundled `workerd pair` (the existing pairing logic), writes a USER service
 * (systemd --user on Linux, a launchd LaunchAgent on macOS) that runs workerd with a key file so console key.set works, and starts it.
 * Re-running is safe: an already-paired machine is not re-paired, the key file and wolves dir are kept, the service file is rewritten and restarted.
 * The service runs workerd in hub-KB mode (WOLFPACK_HUB_KB=1: its wolves read the hub KB and the Work API with this machine's worker token).
 * On a FRESH machine (no service file yet, empty wolves dir) it also turns on wolf.yaml regeneration from the pack
 * (WORKERD_GENERATE_WOLF_YAML=1); a machine that already has wolves keeps whatever its service had (work-wolfpack-ZGWxUy5).
 */
import { spawnSync } from "node:child_process";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CliError } from "../cli/errors.js";
import { UsageError } from "../cli/parse.js";
import { readJoinedHub } from "./local-machine.js";

const SERVICE_NAME = "wolfpack-workerd";
const LAUNCHD_LABEL = "com.wolfpack.workerd";
const DEFAULT_PORT = 7142;

const TAILSCALE_HINT = "is this machine on your Tailscale network? install tailscale and run `tailscale up`";

export interface JoinOptions {
  hub: string;
  code?: string;
  wolvesDir?: string;
  port?: number;
  /** The workerd bundle entry (default: workerd.mjs beside this CLI bundle). */
  workerd?: string;
  /** Write the service file but do not start it. */
  noStart?: boolean;
}

interface JoinPaths {
  home: string;
  configDir: string;
  keyFile: string;
  wolvesDir: string;
  workerd: string;
  node: string;
  port: number;
  logDir: string;
  /** Regenerate wolf.yaml files from the pack (fresh machines only, or kept from an earlier join). */
  generate: boolean;
  /** WOLFPACK_HUB_KB=1 in the service: fresh machines only, else kept as the service file has it. */
  hubKb: boolean;
}

export interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export interface JoinDeps {
  platform: NodeJS.Platform;
  home: string;
  env: NodeJS.ProcessEnv;
  uid: number;
  user: string;
  node: string;
  fetch: typeof fetch;
  run: (cmd: string, args: string[], env?: NodeJS.ProcessEnv) => RunResult;
  log: (m: string) => void;
  /** Default workerd entry (beside the running bundle). */
  defaultWorkerd: () => string;
  runUserRoot?: string;
}

function startUserService(d: JoinDeps): void {
  const dir = path.join(d.runUserRoot ?? "/run/user", String(d.uid));
  const bus = path.join(dir, "bus");
  const derived = existsSync(dir)
    ? { ...d.env, XDG_RUNTIME_DIR: dir, ...(existsSync(bus) ? { DBUS_SESSION_BUS_ADDRESS: `unix:path=${bus}` } : {}) }
    : undefined;
  const sc = `XDG_RUNTIME_DIR=${dir} systemctl --user`;
  const commands = [`sudo loginctl enable-linger ${d.user}`, `${sc} daemon-reload`, `${sc} enable --now ${SERVICE_NAME}`].join("\n");
  const first = d.env.XDG_RUNTIME_DIR ? d.env : derived;
  if (!first)
    throw new CliError(
      "failed",
      `this shell has no systemd user session (${dir} does not exist). The machine is paired and the service is written; run:\n${commands}`,
    );
  let failed = tryStart(d, first);
  if (failed && d.env.XDG_RUNTIME_DIR && derived) failed = tryStart(d, derived);
  if (failed) throw new CliError("failed", `${failed}\n${commands}`);
}

function tryStart(d: JoinDeps, env: NodeJS.ProcessEnv): string | undefined {
  const sc = (...a: string[]) => d.run("systemctl", ["--user", ...a], env);
  const r1 = sc("daemon-reload");
  const r2 = r1.status === 0 ? sc("enable", "--now", `${SERVICE_NAME}.service`) : r1;
  if (r2.status !== 0) return `systemctl --user failed: ${(r2.stderr || r2.stdout).trim()}\nIs a systemd user session running? Run:`;
  const r3 = sc("restart", `${SERVICE_NAME}.service`); // pick up a rewritten unit on re-run
  const r4 = r3.status === 0 ? sc("is-active", `${SERVICE_NAME}.service`) : r3;
  if (r4.status !== 0)
    return `the worker service did not start: ${(r4.stderr || r4.stdout).trim() || "not active"}\nSee: journalctl --user -u ${SERVICE_NAME}\nTo start it by hand, run:`;
  return undefined;
}

/** http(s) hub URL without a trailing slash. */
function normalizeHub(raw: string): string {
  const url = raw.trim().replace(/\/+$/, "");
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new UsageError(`not a valid hub URL: ${raw}`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new UsageError(`the hub URL must be http(s): ${raw}`);
  return url;
}

/**
 * A service flag (WORKERD_GENERATE_WOLF_YAML, WOLFPACK_HUB_KB) is on for a fresh machine (no service file, no wolf in the wolves dir), else kept
 * as the existing service file has it: a machine that already has wolves must not change behaviour on re-join.
 */
function wantFlag(platform: NodeJS.Platform, home: string, wolvesDir: string, name: string): boolean {
  const file = servicePath(platform, home);
  // systemd writes `Environment="NAME=1"` (the closing quote follows the 1, so `=1` matches); launchd writes `<key>NAME</key><string>1</string>`.
  if (existsSync(file)) return new RegExp(`${name}(=|</key><string>)1`).test(readFileSync(file, "utf8"));
  try {
    return readdirSync(wolvesDir).every((n) => n.startsWith("."));
  } catch {
    return true; // no wolves dir yet
  }
}

function resolvePaths(o: JoinOptions, d: Pick<JoinDeps, "home" | "env" | "node" | "defaultWorkerd" | "platform">): JoinPaths {
  const configDir = d.env.WORKERD_CONFIG_DIR?.trim() || path.join(d.home, ".wolfpack", "workerd");
  const port = o.port ?? DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 3141 || port === 3150 || port === 7141 || port === 3230)
    throw new UsageError(`bad --port ${port} (1024-65535; not 3141, 3150, 3230 or 7141)`);
  const wolvesDir = o.wolvesDir ?? path.join(d.home, "wolves", "local");
  return {
    home: d.home,
    configDir,
    keyFile: path.join(configDir, "keys.env"),
    wolvesDir,
    generate: wantFlag(d.platform, d.home, wolvesDir, "WORKERD_GENERATE_WOLF_YAML"),
    hubKb: wantFlag(d.platform, d.home, wolvesDir, "WOLFPACK_HUB_KB"),
    workerd: stableBundlePath(o.workerd ?? d.defaultWorkerd()),
    node: d.node,
    port,
    logDir: path.join(d.home, ".wolfpack", "logs"),
  };
}

/**
 * A service must run through `<root>/wolfpack/...` (the symlink to the active version), never `<root>/versions/<v>/...`: the running bundle's own
 * path comes from node's realpath, so it names the versioned dir, and a unit pinned to it would not follow an update switch. Rewritten only when
 * `<root>/wolfpack` is a symlink to exactly `versions/<v>` of that same <v>; a source checkout or a stray versions/ path is left as given.
 */
function stableBundlePath(file: string): string {
  const m = /^(.*)\/versions\/([^/]+)\/(.+)$/.exec(file);
  if (!m) return file;
  try {
    if (readlinkSync(path.join(m[1]!, "wolfpack")) !== `versions/${m[2]}`) return file;
  } catch {
    return file;
  }
  return path.join(m[1]!, "wolfpack", m[3]!);
}

const wolfdEntry = (p: JoinPaths) => path.join(path.dirname(p.workerd), "wolfd", "wolfd.mjs");

/** The workerd command line, shared by both service formats. */
function workerdArgs(p: JoinPaths): string[] {
  return [p.node, p.workerd, "--wolves", p.wolvesDir, "--host", "127.0.0.1", "--port", String(p.port), "--key-file", p.keyFile];
}

/** A systemd word: double-quoted, with \\ and " escaped, and % and $ doubled (systemd expands both specifiers and variables). */
const q = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%").replace(/\$/g, "$$$$")}"`;

function systemdUnit(p: JoinPaths): string {
  return `[Unit]
Description=Wolfpack worker (workerd)
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=120
StartLimitBurst=10

[Service]
Type=simple
Environment=${q(`HOME=${p.home}`)}
Environment=${q(`WORKERD_CONFIG_DIR=${p.configDir}`)}
Environment=${q(`WORKERD_WOLFD_ENTRY=${wolfdEntry(p)}`)}
${p.hubKb ? `Environment=${q("WOLFPACK_HUB_KB=1")}\n` : ""}${p.generate ? `Environment=${q("WORKERD_GENERATE_WOLF_YAML=1")}\n` : ""}ExecStart=${workerdArgs(p).map(q).join(" ")}
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
`;
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function launchdPlist(p: JoinPaths, envPath: string): string {
  const args = workerdArgs(p)
    .map((a) => `    <string>${xml(a)}</string>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key><string>${xml(p.home)}</string>
    <key>PATH</key><string>${xml(envPath)}</string>
    <key>WORKERD_CONFIG_DIR</key><string>${xml(p.configDir)}</string>
    <key>WORKERD_WOLFD_ENTRY</key><string>${xml(wolfdEntry(p))}</string>
${p.hubKb ? "    <key>WOLFPACK_HUB_KB</key><string>1</string>\n" : ""}${p.generate ? "    <key>WORKERD_GENERATE_WOLF_YAML</key><string>1</string>\n" : ""}  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${xml(path.join(p.logDir, "workerd.log"))}</string>
  <key>StandardErrorPath</key><string>${xml(path.join(p.logDir, "workerd.log"))}</string>
</dict>
</plist>
`;
}

function servicePath(platform: NodeJS.Platform, home: string): string {
  return platform === "darwin"
    ? path.join(home, "Library", "LaunchAgents", `${LAUNCHD_LABEL}.plist`)
    : path.join(home, ".config", "systemd", "user", `${SERVICE_NAME}.service`);
}

function writeAtomic(file: string, text: string, mode = 0o644): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, text, { mode });
  renameSync(tmp, file);
}

function pairedWith(configDir: string): string | undefined {
  try {
    const j = JSON.parse(readFileSync(path.join(configDir, "hub.json"), "utf8")) as { hubUrl?: string };
    return j.hubUrl?.replace(/\/+$/, "");
  } catch {
    return undefined;
  }
}

/** An authed call with the saved worker token: only a 401/403 means it was revoked (any other answer, even an error page, keeps it). */
async function tokenStillWorks(configDir: string, hub: string, f: typeof fetch): Promise<boolean> {
  try {
    const j = JSON.parse(readFileSync(path.join(configDir, "hub.json"), "utf8")) as { token?: string };
    const r = await f(`${hub}/v1/link`, { headers: { authorization: `Bearer ${j.token ?? ""}` }, signal: AbortSignal.timeout(8000) });
    return r.status !== 401 && r.status !== 403;
  } catch {
    return false;
  }
}

async function checkReachable(hub: string, f: typeof fetch): Promise<void> {
  try {
    await f(`${hub}/healthz`, { signal: AbortSignal.timeout(8000) });
  } catch (e) {
    const why = e instanceof Error ? ((e.cause as Error | undefined)?.message ?? e.message) : String(e);
    throw new CliError("failed", `cannot reach the hub at ${hub} (${why}).\nHint: ${TAILSCALE_HINT}`);
  }
}

export async function join(o: JoinOptions, d: JoinDeps): Promise<void> {
  const hub = normalizeHub(o.hub);
  const p = resolvePaths(o, d);
  if (!existsSync(p.workerd))
    throw new CliError("failed", `workerd bundle not found at ${p.workerd}; run join from the installed wolfpack bundle (or pass --workerd <path>)`);
  await checkReachable(hub, d.fetch);

  const already = pairedWith(p.configDir);
  const keep = already === hub && (await tokenStillWorks(p.configDir, hub, d.fetch));
  if (keep) {
    d.log(`already paired with ${hub}; keeping the existing pairing`);
  } else {
    if (already === hub) d.log(`the saved pairing for ${hub} was rejected; pairing again with the code`);
    if (!o.code) throw new UsageError("--code <pairing code> is required (this machine is not paired with that hub yet)");
    const r = d.run(p.node, [p.workerd, "pair", hub, o.code], { ...d.env, WORKERD_CONFIG_DIR: p.configDir });
    if (r.status !== 0) throw new CliError("failed", `pairing failed: ${(r.stderr || r.stdout).trim() || `exit ${r.status}`}`);
    d.log((r.stdout || `paired with ${hub}`).trim());
  }

  mkdirSync(p.configDir, { recursive: true, mode: 0o700 });
  chmodSync(p.configDir, 0o700);
  if (existsSync(path.join(p.configDir, "hub.json"))) chmodSync(path.join(p.configDir, "hub.json"), 0o600);
  if (!existsSync(p.keyFile)) closeSync(openSync(p.keyFile, "a", 0o600));
  chmodSync(p.keyFile, 0o600);
  mkdirSync(p.wolvesDir, { recursive: true });
  mkdirSync(p.logDir, { recursive: true });

  const file = servicePath(d.platform, d.home);
  if (d.platform === "darwin") {
    writeAtomic(file, launchdPlist(p, d.env.PATH || "/usr/bin:/bin:/usr/sbin:/sbin"));
    if (!o.noStart) {
      const target = `gui/${d.uid}`;
      d.run("launchctl", ["bootout", `${target}/${LAUNCHD_LABEL}`]); // not loaded yet is fine
      const r = d.run("launchctl", ["bootstrap", target, file]);
      if (r.status !== 0) throw new CliError("failed", `launchctl bootstrap failed: ${(r.stderr || r.stdout).trim()}`);
    }
  } else if (d.platform === "linux") {
    writeAtomic(file, systemdUnit(p));
    if (!o.noStart) {
      const l = d.run("loginctl", ["enable-linger", d.user]);
      if (l.status !== 0) d.log(`note: could not enable linger; to start the worker at boot without a login run: sudo loginctl enable-linger ${d.user}`);
      startUserService(d);
    }
  } else {
    throw new CliError("failed", `join supports Linux and macOS, not ${d.platform}`);
  }
  d.log(
    `joined ${hub}: worker service ${d.platform === "darwin" ? LAUNCHD_LABEL : SERVICE_NAME} ${o.noStart ? "written (not started)" : "started"}; wolves dir ${p.wolvesDir}`,
  );
  const machine = (await readJoinedHub(p.configDir))?.hostId;
  if (machine) d.log(`Next: add a wolf to this machine from an owner device: wolfpack wolf add <name> --machine ${machine}`);
}

export function realJoinDeps(): JoinDeps {
  return {
    platform: process.platform,
    home: os.homedir(),
    env: process.env,
    uid: process.getuid?.() ?? 0,
    user: os.userInfo().username,
    node: process.execPath,
    fetch,
    run: (cmd, args, env) => {
      const r = spawnSync(cmd, args, { encoding: "utf8", env: env ?? process.env });
      return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? (r.error ? String(r.error) : "") };
    },
    log: (m) => console.log(m),
    defaultWorkerd: () => path.join(path.dirname(fileURLToPath(import.meta.url)), "workerd.mjs"),
  };
}

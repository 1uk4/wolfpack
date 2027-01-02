import { keyUsesFileFor } from "@wolfpack/client/node";
import { resolveEntry, type EntryResolveDeps } from "@wolfpack/engine";
import type { SocketHost } from "@wolfpack/engine/socket-owner";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, mkdirSync, existsSync, rmSync } from "node:fs";
import type { Socket } from "node:net";
import { hostname } from "node:os";
import { basename, dirname, join } from "node:path";
import type { WolfConfig } from "@wolfpack/engine";
import {
  type DrainRequest,
  type DrainStatus,
  SIGN_IN_PIPE_ENV,
  SIGN_IN_SAVED,
  SIGN_IN_SAVING,
  type LoopDraftResponse,
  type LoopRunReply,
  type WolfSendArgs,
  type WolfSendResult,
} from "@wolfpack/protocol";
import { UNIX_PREFIX, postJson, probeSocket } from "../adapters/socket.js";
import { readKeyFileEnv } from "./key-store.js";
import { drainAt, runningAt, undrainAt } from "./updater/wolf-calls.js";
import { wolfTransport } from "../adapters/wolf-transport.js";
import { sendToWolf } from "../adapters/send-wolf.js";
import type { WolfEntry, WolfRegistry } from "../adapters/registry.js";
import { applyPack, type ApplyOptions, type ApplyReport } from "./pack-apply.js";
import type { RunningWork } from "./updater/updater.js";

export type ChildState = "starting" | "online" | "restarting" | "failed" | "stopped";

export interface BackoffOptions {
  /** First restart delay. Doubles per consecutive failure. Default 500. */
  baseMs: number;
  /** Delay cap. Default 30_000. */
  capMs: number;
  /** A child that stays up this long has its consecutive-failure count reset. Default 60_000. */
  healthyResetMs: number;
}

export interface SupervisorOptions {
  wolves: WolfConfig[];
  /**
   * Command (and leading args) that runs wolfd. Default: [node, <resolved @wolfpack/wolfd dist/bin/wolfd.js>],
   * independent of PATH. `--config <file>` plus `--socket <serve.socket>` (or `--port 0`, see transport) is appended.
   */
  command?: string[];
  /**
   * How children listen. "socket" (default when `command` is not overridden): `--socket <wolf serve.socket>`, a path
   * that is stable across workerd restarts, which is what makes orphan adoption possible. "tcp" (default when
   * `command` is overridden): `--port 0`; such children are unfindable after a workerd crash.
   */
  transport?: "socket" | "tcp";
  backoff?: Partial<BackoffOptions>;
  /**
   * True when each wolf runs as the systemd unit `wolfd@<name>` behind a wrapper. Then a restart must go
   * through the unit: killing the wrapper leaves the unit running, and the re-run `systemctl start` is a no-op. Default: true when
   * `command` names wolfd-unit.sh.
   */
  wolfdUnits?: boolean;
  /** @internal Run `systemctl` with this argv (no shell) and return stdout. Default: execFile. Tests inject a fake; nothing else runs systemctl. */
  systemctl?: (args: string[]) => Promise<string>;
  socketHost?: SocketHost;
  /** Consecutive failed restarts tolerated before a wolf is marked failed. Default 10. */
  maxRestarts?: number;
  /** SIGTERM → SIGKILL grace on shutdown. Default 15000: every outer stop limit (unit, plist, desktop) stays above it. */
  graceMs?: number;
  savingGraceMs?: number;
  env?: NodeJS.ProcessEnv;
  /** The Pack key file: its keys are merged over `env` for every wolfd spawn, read fresh each time (so a key.set then restart picks up the new key). */
  keyFile?: string;
  /**
   * `<kbOps>/activity`. When set, each wolfd gets `WOLFPACK_ACTIVITY_LANE=<root>/<wolf>` so its durable activity events go to workerd's outbox
   * (activity-feed.ts). Unset (default): the variable is left as inherited and wolfd posts to the hub directly.
   */
  activityLaneRoot?: string;
  /** Surfaced lines, already prefixed with `[name]`. Default: process.stderr. */
  log?: (line: string) => void;
}

type RestartResult = { invocation?: string; unconfirmed?: true };

export interface ChildStatus {
  name: string;
  state: ChildState;
  pid: number | null;
  url: string | null;
  /** True when this wolfd was found already running on its socket (orphan of a previous workerd) rather than spawned. */
  adopted: boolean;
  /** Total restarts since the supervisor started. */
  restarts: number;
  /** Consecutive failures feeding the backoff. */
  failures: number;
  nextRestartInMs: number | null;
  logFile: string;
}

const SERVING = /serving (https?:\/\/\S+|unix:\S+)/;
const ADOPT_POLL_MS = 1000;
const ADOPT_ANSWER_MS = 10_000;
const SAVED_MARGIN_MS = 1000;

/**
 * The wolfd command, run with the current node (no PATH lookup). Entry: WORKERD_WOLFD_ENTRY, then wolfd/wolfd.mjs beside the
 * running bundle, then the repo's packages/wolfd/dist/bin/wolfd.js (dev). wolfd is released per wolf under
 * ~/release/packages/wolfd/dist/bin/wolfd.js (deploy/release/launch.sh), so a host that runs workerd without a repo sets the env var.
 */
export function defaultWolfdCommand(deps: EntryResolveDeps = {}): string[] {
  const entry = resolveEntry(
    { envVar: "WORKERD_WOLFD_ENTRY", beside: join("wolfd", "wolfd.mjs"), installed: [], repo: join("wolfd", "dist", "bin", "wolfd.js") },
    deps,
  );
  if (!entry) throw new Error("cannot find wolfd to supervise: set WORKERD_WOLFD_ENTRY to the wolfd entry (wolfd.mjs or packages/wolfd/dist/bin/wolfd.js)");
  return [process.execPath, entry];
}

function execSystemctl(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("systemctl", args, { timeout: 30_000, windowsHide: true }, (err, stdout) =>
      err ? reject(new Error(`systemctl ${args[0]} failed`)) : resolve(stdout),
    );
  });
}

function silentSocket(name: string, sock: string, reason: string, pids: string[], platform: NodeJS.Platform, online: boolean): string {
  const state = online ? "still shown online but cannot be reached" : "offline";
  const held = reason === "timeout" ? ", and updates on this machine are held back until it answers or is stopped" : "";
  const kept = `so that two never write the same session. The wolf is ${state}${held}.`;
  const quoted = (path: string) => `'${path.replaceAll("'", "'\\''")}'`;
  const find = platform === "darwin" ? `/usr/sbin/lsof -w -t ${quoted(sock)}` : `ss -xlp | grep -F ${quoted(sock)}`;
  const denied = reason === "EACCES" || reason === "EPERM";
  if (denied || (reason === "ECONNREFUSED" && pids.length === 0)) {
    const check = denied ? `Check the permissions for the user workerd runs as: ls -ld ${quoted(dirname(sock))} ${quoted(sock)}` : `Check with: ${find}`;
    return `cannot connect to the socket ${sock} of wolf ${name} (${reason}), so it is unknown whether a process holds it. The socket is left in place ${kept} ${check}`;
  }
  const stop = pids.length
    ? `To stop it by hand, run \`kill ${pids.join(" ")}\` (the pid from lsof)`
    : `To stop it by hand, find its pid with \`${find}\` (as the user that process runs as), then run \`kill <pid>\``;
  const said = reason.startsWith("status ") ? `answered with ${reason}, not 200` : `does not answer (${reason})`;
  return `a process holds the socket ${sock} of wolf ${name} but ${said}. It is left running ${kept} ${stop}, with \`kill -9\` if it stays.`;
}

class Child {
  state: ChildState = "stopped";
  proc: ChildProcess | null = null;
  url: string | null = null;
  adopted = false;
  adoptTimer: NodeJS.Timeout | null = null;
  restarts = 0;
  failures = 0;
  nextRestartAt: number | null = null;
  launches = 0;
  lastRestart: Promise<RestartResult> | undefined;
  joinable: Promise<RestartResult> | undefined;
  startedAt = 0;
  saving = false;
  savedAt = 0;
  running?: RunningWork[];
  stop: { proc: ChildProcess; done: Promise<void> } | null = null;
  rearm: (() => void) | null = null;
  timer: NodeJS.Timeout | null = null;
  healthyTimer: NodeJS.Timeout | null = null;
  readonly logFile: string;
  constructor(public config: WolfConfig) {
    this.logFile = join(config.den, "logs", "wolfd.log");
  }
}

export type SupervisorChange = { type: "add"; config: WolfConfig } | { type: "remove"; name: string };

export function backoffDelay(failures: number, b: BackoffOptions): number {
  return Math.min(b.capMs, b.baseMs * 2 ** Math.max(0, failures - 1));
}

/** Runs one wolfd child per wolf; restarts crashes with exponential backoff; implements WolfRegistry for the proxy. */
export class Supervisor implements WolfRegistry {
  private readonly children = new Map<string, Child>();
  private readonly backoff: BackoffOptions;
  private readonly maxRestarts: number;
  private readonly graceMs: number;
  private readonly savingGraceMs: number;
  private readonly command: string[];
  private readonly transport: "socket" | "tcp";
  private readonly wolfdUnits: boolean;
  private stopping = false;
  private readonly removing = new Set<Promise<void>>();
  private started = false;
  private readonly listeners = new Set<(e: SupervisorChange) => void>();

  constructor(private readonly opts: SupervisorOptions) {
    this.backoff = { baseMs: 500, capMs: 30_000, healthyResetMs: 60_000, ...opts.backoff };
    this.maxRestarts = opts.maxRestarts ?? 10;
    this.graceMs = opts.graceMs ?? 15_000;
    this.savingGraceMs = opts.savingGraceMs ?? 17_000;
    this.command = opts.command ?? defaultWolfdCommand();
    this.transport = opts.transport ?? (opts.command ? "tcp" : "socket");
    this.wolfdUnits = opts.wolfdUnits ?? this.command.some((a) => basename(a) === "wolfd-unit.sh");
    for (const w of opts.wolves) this.children.set(w.identity.name, new Child(w));
  }

  /** Subscribe to wolves added / removed at runtime. Returns an unsubscribe. */
  onChange(l: (e: SupervisorChange) => void): () => void {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  }
  private emit(e: SupervisorChange): void {
    for (const l of [...this.listeners]) {
      try {
        l(e);
      } catch {
        /* a listener must not break the supervisor */
      }
    }
  }

  /** Add a wolf at runtime (spawned at once when the supervisor is already running). */
  addWolf(config: WolfConfig): void {
    const name = config.identity.name;
    if (this.children.has(name)) throw new Error(`wolf ${name} is already supervised`);
    const c = new Child(config);
    this.children.set(name, c);
    if (this.started && !this.stopping) this.spawnChild(c);
    this.emit({ type: "add", config });
  }

  /**
   * A wolf's wolf.yaml was re-read after a settings save: take only the restart-free, announced field (`color`) into the live config.
   * Everything else (file, serve.socket, den, transport, keys, domains) stays as the running child was started until a real restart.
   * Returns the merged config, or undefined when the wolf is not supervised. Does not restart the child.
   */
  reloadConfig(fresh: WolfConfig): WolfConfig | undefined {
    const c = this.children.get(fresh.identity.name);
    if (!c) return undefined;
    const { color: _old, ...rest } = c.config;
    c.config = { ...rest, ...(fresh.color ? { color: fresh.color } : {}) };
    return c.config;
  }

  /** Stop and forget a wolf. */
  async removeWolf(name: string): Promise<void> {
    const c = this.children.get(name);
    if (!c) return;
    this.children.delete(name);
    const stopped = this.stopChild(c);
    this.removing.add(stopped);
    await stopped;
    this.removing.delete(stopped);
    this.emit({ type: "remove", name });
  }

  start(): void {
    this.started = true;
    for (const c of this.children.values()) this.spawnChild(c);
  }

  /** Resolves once every child is online or failed (or the timeout elapses). */
  async whenSettled(timeoutMs = 30_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if ([...this.children.values()].every((c) => c.state === "online" || c.state === "failed")) return;
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  // ---- WolfRegistry
  wolves(): WolfEntry[] {
    return [...this.children.values()].map((c) => ({ name: c.config.identity.name, id: c.config.identity.id, host: hostname() }));
  }
  configs(): WolfConfig[] {
    return [...this.children.values()].map((c) => c.config);
  }
  has(name: string): boolean {
    return this.children.has(name);
  }
  upstream(name: string): string | undefined {
    const c = this.children.get(name);
    return c?.state === "online" && c.url ? c.url : undefined;
  }

  status(): ChildStatus[] {
    return [...this.children.values()].map((c) => ({
      name: c.config.identity.name,
      state: c.state,
      pid: c.proc?.pid ?? null,
      url: c.url,
      adopted: c.adopted,
      restarts: c.restarts,
      failures: c.failures,
      nextRestartInMs: c.nextRestartAt === null ? null : Math.max(0, c.nextRestartAt - Date.now()),
      logFile: c.logFile,
    }));
  }

  async stop(): Promise<void> {
    this.stopping = true;
    await Promise.all([...[...this.children.values()].map((c) => this.stopChild(c)), ...this.removing]);
  }

  private line(c: Child, text: string): void {
    const name = c.config.identity.name;
    try {
      mkdirSync(join(c.config.den, "logs"), { recursive: true });
      appendFileSync(c.logFile, `${new Date().toISOString()} ${text}\n`);
    } catch {
      /* logging must never take the supervisor down */
    }
    (this.opts.log ?? ((l) => process.stderr.write(`${new Date().toISOString()} ${l}\n`)))(`[${name}] ${text}`);
  }

  private pipeLines(c: Child, stream: NodeJS.ReadableStream, tag: string): void {
    let buf = "";
    stream.setEncoding?.("utf8");
    stream.on("data", (chunk: string) => {
      buf += chunk;
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        this.handleLine(c, buf.slice(0, i), tag);
        buf = buf.slice(i + 1);
      }
    });
    stream.on("end", () => {
      if (buf) this.handleLine(c, buf, tag);
    });
  }

  private handleLine(c: Child, text: string, tag: string): void {
    this.line(c, tag ? `${tag} ${text}` : text);
    const m = SERVING.exec(text);
    if (m && c.state === "starting") {
      c.url = m[1];
      c.state = "online";
      c.healthyTimer = setTimeout(() => {
        c.failures = 0;
      }, this.backoff.healthyResetMs);
      c.healthyTimer.unref();
    }
  }

  private spawnChild(c: Child): void {
    if (this.stopping) {
      c.state = "stopped";
      return;
    }
    c.state = "starting";
    c.url = null;
    c.adopted = false;
    c.nextRestartAt = null;
    c.startedAt = Date.now();
    const launch = ++c.launches;
    if (this.transport === "socket") {
      void this.adoptOrSpawn(c, launch).catch((e: unknown) => {
        this.line(c, `supervisor: launch failed: ${e instanceof Error ? e.message : String(e)}`);
        if (!this.stopping && c.launches === launch && c.state === "starting" && !c.proc) this.scheduleRestart(c);
      });
      return;
    }
    this.launch(c, ["--port", "0"]);
  }

  /**
   * Socket mode: a wolfd already listening on the wolf's socket is an orphan of a previous workerd — adopt it
   * (never a second wolfd on the same den), offline until it answers. A socket file nobody listens on is stale: remove it, then spawn.
   */
  private async adoptOrSpawn(c: Child, launch: number): Promise<void> {
    const sock = c.config.serve.socket;
    let why: [string, string[]] = ["", []];
    const probe = await probeSocket(sock, undefined, (...w) => (why = w), this.opts.socketHost);
    if (this.stopping || c.launches !== launch || c.state !== "starting") return;
    if (probe !== "gone") {
      c.adopted = true;
      c.url = UNIX_PREFIX + sock;
      if (probe === "live") c.state = "online";
      const silent = probe === "silent" ? `: ${this.silentLine(c, sock, why, false)}` : "";
      this.line(c, `supervisor: adopted orphan wolfd on ${sock}${silent}`);
      this.watchAdopted(c, sock, probe === "silent");
      return;
    }
    if (existsSync(sock)) {
      try {
        rmSync(sock, { force: true });
        this.line(c, `supervisor: removed stale socket ${sock}`);
      } catch (e) {
        // A socket in a dir workerd may not write (a per-wolf runtime dir owned by another user): the wolfd that owns it replaces it itself.
        this.line(c, `supervisor: stale socket ${sock} left in place: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    this.launch(c, ["--socket", sock]);
  }

  private silentLine(c: Child, sock: string, [reason, pids]: [string, string[]], online: boolean): string {
    return silentSocket(c.config.identity.name, sock, reason, pids, this.opts.socketHost?.platform ?? process.platform, online);
  }

  /** An adopted wolfd has no process handle; poll it and fall back to the restart path only once nothing listens on its socket. */
  private watchAdopted(c: Child, sock: string, silent: boolean): void {
    let probing = false;
    let reported = silent;
    const timer = setInterval(() => {
      if (probing) return;
      probing = true;
      let why: [string, string[]] = ["", []];
      void probeSocket(sock, ADOPT_ANSWER_MS, (...w) => (why = w), this.opts.socketHost).then((probe) => {
        probing = false;
        if (c.adoptTimer !== timer || this.stopping) return;
        if (probe === "live") {
          if (silent) this.line(c, "supervisor: adopted wolfd answers");
          silent = reported = false;
          c.state = "online";
        } else if (probe === "silent") {
          if (!reported) this.line(c, `supervisor: ${this.silentLine(c, sock, why, c.state === "online")}`);
          silent = reported = true;
        } else {
          clearInterval(timer);
          c.adoptTimer = null;
          c.url = null;
          c.adopted = false;
          this.line(c, "supervisor: adopted wolfd stopped answering");
          this.scheduleRestart(c);
        }
      });
    }, ADOPT_POLL_MS);
    c.adoptTimer = timer;
    timer.unref();
  }

  /**
   * The Pack key file's env for one wolf. Only API-key wolves get ANTHROPIC_API_KEY: a plug-in wolf (and any wolf whose transport
   * cannot be determined, see wolfTransport) never receives the metered key.
   */
  private packKeysFor(config: WolfConfig): Record<string, string> {
    const env = readKeyFileEnv(this.opts.keyFile!, this.opts.env ?? process.env);
    if (wolfTransport(config, this.opts.env ?? process.env) !== "api") delete env.ANTHROPIC_API_KEY;
    return env;
  }

  private launch(c: Child, listenArgs: string[]): void {
    const [cmd, ...lead] = this.command;
    const proc = spawn(cmd, [...lead, "--config", c.config.file, ...listenArgs], {
      env: {
        ...(this.opts.env ?? process.env),
        ...(this.opts.keyFile ? { ...this.packKeysFor(c.config), WOLFPACK_KEY_USES_FILE: keyUsesFileFor(this.opts.keyFile) } : {}),
        ...(this.opts.activityLaneRoot ? { WOLFPACK_ACTIVITY_LANE: join(this.opts.activityLaneRoot, c.config.identity.name) } : {}),
        WOLFPACK_SUPERVISED: "workerd",
        [SIGN_IN_PIPE_ENV]: "3",
      },
      stdio: ["ignore", "pipe", "pipe", "pipe"],
    });
    c.proc = proc;
    c.saving = false;
    c.savedAt = 0;
    c.running = undefined;
    this.listenForSignIn(c, proc, proc.stdio[3] as Socket);
    this.line(c, `supervisor: spawned pid ${proc.pid ?? "?"}`);
    this.pipeLines(c, proc.stdout!, "");
    this.pipeLines(c, proc.stderr!, "");
    proc.on("error", (e) => this.line(c, `supervisor: spawn error: ${e.message}`));
    proc.on("close", (code, signal) => this.onExit(c, proc, code, signal));
  }

  private listenForSignIn(c: Child, proc: ChildProcess, pipe: Socket): void {
    pipe.on("error", () => {});
    pipe.on("data", (chunk: Buffer) => {
      const saving = chunk.lastIndexOf(SIGN_IN_SAVING);
      const saved = chunk.lastIndexOf(SIGN_IN_SAVED);
      if (saving === saved || c.proc !== proc) return;
      c.saving = saving > saved;
      if (saving >= 0) c.savedAt = 0;
      if (!c.saving) c.savedAt ||= Date.now();
      c.rearm?.();
    });
    pipe.unref();
  }

  private onExit(c: Child, proc: ChildProcess, code: number | null, signal: NodeJS.Signals | null): void {
    if (c.proc !== proc) return;
    c.proc = null;
    c.url = null;
    if (c.healthyTimer) clearTimeout(c.healthyTimer);
    this.line(c, `supervisor: exited code=${code} signal=${signal}`);
    if (this.stopping) {
      c.state = "stopped";
      return;
    }
    this.scheduleRestart(c);
  }

  private scheduleRestart(c: Child): void {
    // A child that was up past the healthy window counts as a fresh failure sequence.
    if (Date.now() - c.startedAt >= this.backoff.healthyResetMs) c.failures = 0;
    c.failures += 1;
    if (c.failures > this.maxRestarts) {
      c.state = "failed";
      this.line(c, `supervisor: giving up after ${this.maxRestarts} consecutive restarts; wolf marked failed`);
      return;
    }
    const delay = backoffDelay(c.failures, this.backoff);
    c.state = "restarting";
    c.nextRestartAt = Date.now() + delay;
    this.line(c, `supervisor: restart #${c.restarts + 1} in ${delay}ms`);
    c.timer = setTimeout(() => {
      c.timer = null;
      c.restarts += 1;
      this.spawnChild(c);
    }, delay);
  }

  /**
   * Restart one wolf's wolfd now (no backoff). Unit-wrapped wolves (and wolfds adopted from such a unit) go through `systemctl restart
   * wolfd@<name>` and count as restarted only if the unit's InvocationID changed; the wrapper is re-run afterwards. Plain children are stopped
   * and spawned once: the crash restart their exit schedules is dropped. An adopted wolfd outside a unit cannot be restarted from here.
   */
  restartWolf(name: string): Promise<RestartResult> {
    const c = this.children.get(name);
    if (c?.joinable && !this.stopping) return c.joinable;
    const again = () => this.restartNow(name, () => (c!.joinable = undefined));
    const run: Promise<RestartResult> = (c?.lastRestart ? c.lastRestart.then(again, again) : again()).finally(() => {
      if (c?.joinable === run) c.joinable = undefined;
    });
    if (c) c.joinable = c.lastRestart = run;
    return run;
  }

  private async restartNow(name: string, starting: () => void): Promise<RestartResult> {
    const c = this.children.get(name);
    if (!c) throw new Error(`no such wolf ${name}`);
    if (this.stopping) throw new Error("workerd is shutting down");
    if (c.adopted && !this.wolfdUnits)
      throw new Error("this wolfd was adopted from a previous workerd and has no process handle; restart it from its own unit");
    await this.stopChild(c);
    if (this.stopping) throw new Error("workerd is shutting down");
    if (c.timer) clearTimeout(c.timer);
    c.timer = null;
    c.nextRestartAt = null;
    c.failures = 0;
    if (!this.wolfdUnits) {
      starting();
      this.spawnChild(c);
      return {};
    }
    const unit = `wolfd@${name}.service`;
    const sc = this.opts.systemctl ?? execSystemctl;
    const invocation = async () => (await sc(["show", "-p", "InvocationID", "--value", unit])).trim();
    // Between stopChild above and the respawn in `finally` below, this wolf has no supervision: a crash in that gap is not restarted by us.
    // The window is a couple of systemctl calls long, and the unit itself is restarted by systemd meanwhile.
    try {
      const before = await invocation(); // a failing first read throws here, before anything is restarted
      starting();
      await sc(["restart", unit]);
      let after: string;
      try {
        after = await invocation();
      } catch {
        return { unconfirmed: true }; // the restart went through; only the confirming read failed
      }
      if (!after || after === before) throw new Error("the wolf did not restart");
      return { invocation: after };
    } finally {
      if (!this.stopping) {
        try {
          this.spawnChild(c); // re-attach the wrapper (its `systemctl start` is a no-op on an active unit)
        } catch (e) {
          // Never let a respawn failure replace the error (or result) of the restart itself.
          this.line(c, `supervisor: could not re-attach after restart: ${String((e as Error)?.message ?? e).split("\n")[0]}`);
        }
      }
    }
  }

  /**
   * A pack revision arrived: write each supervised wolf's wolf.yaml from pack + local (when `generate`) and restart only the wolves
   * whose restart-class keys changed, through restartWolf. See pack-apply.ts and pack-changes.ts.
   */
  applyPack(o: Omit<ApplyOptions, "host">): Promise<ApplyReport> {
    return applyPack({
      ...o,
      host: { wolves: () => this.configs().map((c) => ({ name: c.identity.name, file: c.file })), restart: (n) => this.restartWolf(n) },
    });
  }

  async wolfBusy(name: string): Promise<boolean> {
    return (await this.wolfRunning(name)) !== false;
  }

  async wolfRunning(name: string): Promise<false | RunningWork[]> {
    const c = this.children.get(name);
    return c?.url ? runningAt(c.url, name, c) : false;
  }

  async wolfDrain(name: string, request: DrainRequest): Promise<DrainStatus | "unsupported"> {
    const c = this.children.get(name);
    if (c?.adopted && !this.wolfdUnits) return "unsupported";
    if (!c?.url) throw new Error(`wolf ${name} is not online`);
    return drainAt(c.url, name, request, c);
  }

  async wolfUndrain(name: string, id: string): Promise<void> {
    const url = this.children.get(name)?.url;
    if (url) await undrainAt(url, name, id);
  }

  /** F7-8: ask this wolf's wolfd to push its pooled observations for `workId` to the hub (its flushWorkObservations route). Rejects when the wolf is not online or wolfd refuses. */
  async flushObservations(name: string, workId: string): Promise<{ pushed: number; pending: number }> {
    const url = this.children.get(name)?.url;
    if (!url) throw new Error(`wolf ${name} is not online`);
    const r = (await postJson(url, `/v1/wolves/${encodeURIComponent(name)}/work/observations/flush`, { workId }, 25_000)) as {
      pushed?: number;
      pending?: number;
    };
    return { pushed: Number(r.pushed) || 0, pending: Number(r.pending) || 0 };
  }

  /** F7-9: ask this wolf's wolfd whether the live thread on `workId` is running (its graduationBusy route). Rejects when the wolf is not online. */
  async graduationBusy(name: string, workId: string): Promise<{ busy: boolean; reason?: string }> {
    const url = this.children.get(name)?.url;
    if (!url) throw new Error(`wolf ${name} is not online`);
    const r = (await postJson(url, `/v1/wolves/${encodeURIComponent(name)}/work/graduation/busy`, { workId }, 8_000)) as { busy?: boolean; reason?: string };
    return { busy: r.busy === true, ...(r.reason ? { reason: r.reason } : {}) };
  }

  /** work-wolfpack-5lTvLWP: hand a wolf message (`inbound`) or the owner's decision on one (`decided`) to this wolf's wolfd. Rejects when the wolf is not online or wolfd refuses. */
  async wolfMessage(name: string, route: "inbound" | "decided", body: object): Promise<{ status: string }> {
    const url = this.children.get(name)?.url;
    if (!url) throw new Error(`wolf ${name} is not online`);
    return (await postJson(url, `/v1/wolves/${encodeURIComponent(name)}/messages/${route}`, body, 12_000)) as { status: string };
  }

  wolfSend(a: WolfSendArgs): Promise<WolfSendResult> {
    return sendToWolf(this.children.get(a.wolf)?.url ?? undefined, a);
  }

  /** work-wolfpack-uQZeXFE: ask this wolf's wolfd to start one loop run (its loopRun route). Rejects when the wolf is not online. */
  async loopRun(name: string, a: { workId: string; runId: string; whenBusy: "parallel" | "wait" }): Promise<LoopRunReply> {
    const url = this.children.get(name)?.url;
    if (!url) throw new Error(`wolf ${name} is not online`);
    return (await postJson(url, `/v1/wolves/${encodeURIComponent(name)}/loops/run`, a, 12_000)) as LoopRunReply;
  }

  /** work-wolfpack-z13FpiK: ask this wolf's wolfd to draft a loop (its loopDraft route; one helper model call). Rejects when the wolf is not online or the draft fails. */
  async loopDraft(name: string, a: { domain: string; description: string; current?: Record<string, unknown>; timezone?: string }): Promise<LoopDraftResponse> {
    const url = this.children.get(name)?.url;
    if (!url) throw new Error(`wolf ${name} is not online`);
    return (await postJson(url, `/v1/wolves/${encodeURIComponent(name)}/loops/draft`, a, 65_000)) as LoopDraftResponse;
  }

  /** F9d: hand this wolf's wolfd the deferred promote for a graduated item (its graduationPromote route). Rejects when the wolf is not online. */
  async graduationPromote(name: string, workId: string): Promise<{ status: "started" | "already" | "failed"; error?: string }> {
    const url = this.children.get(name)?.url;
    if (!url) throw new Error(`wolf ${name} is not online`);
    const r = (await postJson(url, `/v1/wolves/${encodeURIComponent(name)}/work/graduation/promote`, { workId }, 10_000)) as {
      status?: string;
      error?: string;
    };
    // An answer we do not know is not a started promote: report it as failed (the hub clears the marker; the wolf logs its own failures).
    const status = r.status === "already" || r.status === "started" ? r.status : "failed";
    return { status, ...(r.error ? { error: r.error } : {}) };
  }

  private stopChild(c: Child): Promise<void> {
    if (c.timer) clearTimeout(c.timer);
    c.timer = null;
    if (c.healthyTimer) clearTimeout(c.healthyTimer);
    if (c.adoptTimer) clearInterval(c.adoptTimer);
    c.adoptTimer = null;
    // An adopted wolfd was not started by us and is left running (that is the point of adoption).
    c.adopted = false;
    const proc = c.proc;
    if (!proc || proc.exitCode !== null || proc.signalCode !== null) {
      if (c.state !== "failed") c.state = "stopped";
      return Promise.resolve();
    }
    if (c.stop?.proc === proc) return c.stop.done;
    const done = new Promise<void>((resolve) => {
      const stopAt = Date.now();
      let kill: NodeJS.Timeout;
      const expired = () => {
        c.rearm = null;
        this.line(c, "supervisor: grace expired, SIGKILL");
        proc.kill("SIGKILL");
      };
      const arm = () => {
        const most = stopAt + Math.max(this.graceMs, this.savingGraceMs);
        const usual = Math.max(stopAt + this.graceMs, c.savedAt ? c.savedAt + SAVED_MARGIN_MS : 0);
        clearTimeout(kill);
        kill = setTimeout(expired, Math.max(0, (c.saving ? most : Math.min(most, usual)) - Date.now()));
      };
      c.rearm = arm;
      arm();
      proc.once("close", () => {
        c.rearm = null;
        clearTimeout(kill);
        resolve();
      });
      proc.kill("SIGTERM");
    });
    c.stop = { proc, done };
    return done;
  }
}

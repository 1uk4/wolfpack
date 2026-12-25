/**
 * Command channel, machine side: runs the `cmd` frames the hub sends over the link and answers each with one `cmd.result`.
 * `supported()` is what the hello advertises; a command the machine cannot run is simply not advertised (the hub then answers
 * `not_sent_unsupported`). Nothing here persists a command or its result.
 */
import { execFile } from "node:child_process";
import { open } from "node:fs/promises";
import type { KeyHandler, KeyResult } from "../ports/key-handler.js";
import type { Updater } from "../services/updater/updater.js";
import { inUserManager } from "../services/updater/adapters.js";
import { readKeyUses, writeKeyUses } from "@wolfpack/client/node";
import { providerForSlot } from "@wolfpack/client/runtime";
import { readSubscriptionFile, writeSubscriptionFile, type SubscriptionResult } from "../services/subscription.js";
import { rootUpdateUnit } from "../services/updater/adapters.js";
import { writeUpdateRequest } from "../services/updater/request.js";
import {
  COMMAND_LOGS_MAX_BYTES,
  UPDATE_COMPONENTS,
  WORKERD_RESTART_EXIT_CODE,
  type CommandKind,
  type CommandResultCode,
  type LinkCmd,
  type LinkCmdResult,
  type LogsData,
  type RestartData,
  type RestartedWolf,
  type LoopDraftResponse,
  type LoopRunReply,
} from "@wolfpack/protocol";

/** Where a service's log lines come from: a systemd unit (Linux) or a log file (a supervised wolf's wolfd log, on any platform). */
export interface LogSource {
  unit?: string;
  file?: string;
}

/** The services `logs.fetch` may read on a machine without any configuration. A fixed allowlist: the name is never used as a path or a unit by itself. */
export const DEFAULT_LOG_UNITS: Readonly<Record<string, string>> = { workerd: "workerd.service", hubd: "hubd.service" };

/** What wolves.restart needs from the supervisor. Exported so the Keys editor can restart wolves after a key change. */
export interface WolfControl {
  names(): string[];
  /** wasActive: the wolfd is up. midReply: a turn is running in it (restarting would cut a reply off). */
  status(name: string): Promise<{ wasActive: boolean; midReply: boolean }>;
  /** Stop and respawn one wolf's wolfd. Rejects when it cannot. */
  restart(name: string): Promise<void | { unconfirmed?: boolean }>;
}

/** The status read: every named wolf (default all), without restarting anything. */
export async function readWolfStatus(w: Pick<WolfControl, "names" | "status">, names?: string[]): Promise<RestartedWolf[]> {
  return Promise.all((names ?? w.names()).map(async (wolf) => ({ wolf, ...(await w.status(wolf).catch(() => ({ wasActive: false, midReply: false }))) })));
}

/**
 * Read each wolf's status, then restart the named wolves (all when none named) right away. Failures are reported per wolf; the rest still restart.
 * The status snapshot is taken once, before the parallel restarts begin, so `midReply` and `wasActive` describe the state at the start, not at the moment each wolf was cut off.
 */
export async function restartWolves(
  w: WolfControl,
  names?: string[],
): Promise<{ ok: true; data: RestartData; message?: string } | { ok: false; code: "restart_failed" | "not_found"; message: string; data: RestartData }> {
  const known = new Set(w.names());
  const unknown = (names ?? []).filter((n) => !known.has(n));
  if (unknown.length)
    return {
      ok: false,
      code: "not_found",
      message: `no such wolf on this machine: ${unknown.map((n) => JSON.stringify(n.slice(0, 40))).join(", ")}`,
      data: { restarted: [] },
    };
  const before = await readWolfStatus(w, names);
  const restarted: RestartedWolf[] = [];
  const failed: string[] = [];
  let unconfirmed = false;
  // In parallel: restarting many wolves one by one would pass the hub's 15 s timeout.
  const outcomes = await Promise.allSettled(before.map((s) => w.restart(s.wolf)));
  outcomes.forEach((o, i) => {
    if (o.status === "fulfilled") {
      restarted.push(before[i]!);
      if (o.value && o.value.unconfirmed) unconfirmed = true;
    } else failed.push(`${before[i]!.wolf}: ${String((o.reason as Error)?.message ?? o.reason).split("\n")[0]}`);
  });
  return failed.length
    ? { ok: false, code: "restart_failed", message: `could not restart ${failed.join("; ")}`.slice(0, 1000), data: { restarted } }
    : { ok: true, data: { restarted }, ...(unconfirmed ? { message: "restarted, but could not confirm" } : {}) };
}

/**
 * True when something will start this workerd again after it exits 75: a systemd service (systemd sets INVOCATION_ID for every unit and
 * also JOURNAL_STREAM or NOTIFY_SOCKET for most; failing those, being a direct child of pid 1). A bare INVOCATION_ID exported into a shell
 * is not enough. my-hub's unit has Restart=on-failure. The Mac app does NOT respawn workerd (apps/desktop/electron/supervisor.cjs), and its
 * supervisor marks every child it spawns with WOLFPACK_EXIT_WITH_PARENT=1, so that wins. A bare terminal run has no supervisor either.
 */
export function canRestartSelf(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, ppid: number = process.ppid): boolean {
  if (env.WOLFPACK_EXIT_WITH_PARENT === "1") return false;
  return platform === "linux" && !!env.INVOCATION_ID && (!!env.JOURNAL_STREAM || !!env.NOTIFY_SOCKET || ppid === 1);
}

/**
 * True when this workerd should advertise the ROOT-unit update path (update.apply, wolfpack-auto-update units): a systemd workerd that is NOT a
 * user-manager unit. The servers run workerd as `User=workerd` under a system unit (deploy/workerd/workerd.service), so uid is not the test; a
 * systemd --user workerd (XDG_RUNTIME_DIR/systemd exists) has no root units and uses the bundle updater instead.
 */
export function hasRootUpdateUnits(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  ppid: number = process.ppid,
  exists?: (p: string) => boolean,
): boolean {
  return canRestartSelf(env, platform, ppid) && !inUserManager(env, exists);
}

export interface CommandRunnerOptions {
  /** Enables key.set / key.remove. Needs `hostId` (bound into the seal by the Keys task). */
  keys?: KeyHandler;
  hostId?: string;
  /** Present only when workerd can be respawned (see canRestartSelf): enables workerd.restart. `stop` is workerd's normal shutdown; `exit` ends the process after it (or after `fallbackMs`, default 10 s, if stop hangs). */
  restartSelf?: { stop: () => Promise<void>; exit: (code: number) => void; fallbackMs?: number };
  /** Enables update.run: runs `systemctl` with this argv (no shell). Present only on a systemd host that has the wolfpack-auto-update units. */
  update?: {
    systemctl: (argv: string[]) => Promise<{ code: number; stdout: string; stderr?: string }>;
    /** Per-read limit for the busy check (default 2000 ms; the hub gives a command 8 s to ack). */ showTimeoutMs?: number;
  };
  /**
   * Root hosts on the one update path (deploy/update/): update.run writes a strict request file in `stateDir` and starts the root oneshot
   * `wolfpack-update@run.service` through polkit (update.rollback starts `@rollback`); the oneshot does the switch, restarts and health check.
   * Wins over `update` for update.run and update.rollback; update.apply stays on the old units until their cleanup task.
   */
  rootUpdate?: {
    systemctl: (argv: string[]) => Promise<{ code: number; stdout: string; stderr?: string }>;
    stateDir: string;
    channel: () => "stable" | "main";
    /** True when no wolf is running a turn. Checked before the request is written unless `force`. */
    wolvesIdle: () => Promise<boolean>;
  };
  /** The one bundle updater (services/updater): update.run and update.rollback on user installs (Mac, Linux). Wins over `update` for update.run. */
  updater?: Updater;
  /** Enables observations.flush (F7-8): ask the named wolf's wolfd to push its pooled observations for `workId` to the hub. Rejects when the wolf cannot. */
  observations?: { flush(wolf: string, workId: string): Promise<{ pushed: number; pending: number }> };
  /** Enables graduation.busy (F7-9): ask the named wolf's wolfd whether the live thread on `workId` is running. Rejects when the wolf cannot answer. */
  graduation?: {
    busy(wolf: string, workId: string): Promise<{ busy: boolean; reason?: string }>;
    /** Enables graduation.promote (F9d): ask the wolf's wolfd to promote its topics for a graduated item, once. */
    promote?(wolf: string, workId: string): Promise<{ status: "started" | "already" | "failed"; error?: string }>;
  };
  /** Enables loop.run (work-wolfpack-uQZeXFE): ask the named wolf's wolfd to start one loop run in its own thread. Rejects when the wolf cannot answer. */
  loops?: {
    run(wolf: string, a: { workId: string; runId: string; whenBusy: "parallel" | "wait" }): Promise<LoopRunReply>;
    /** loop.draft (work-wolfpack-z13FpiK): the wolf drafts a loop's prompt and settings; rejects when it cannot. */
    draft?(wolf: string, a: { domain: string; description: string; current?: Record<string, unknown>; timezone?: string }): Promise<LoopDraftResponse>;
  };
  /** Enables subscription.get / subscription.set (work-wolfpack-j5cXJoQ): the update subscription file this machine's updater reads. */
  subscription?: { file: string };
  /** Enables key.uses: the pack-wide "Use for" ticks sidecar next to the key file. Unsealed; carries no key. */
  keyUses?: { file: string };
  /** The wolves this workerd supervises. Absent (link-only: it supervises none) = wolves.restart is not advertised. */
  wolves?: WolfControl;
  platform?: NodeJS.Platform;
  /** Extra log sources by service name (the supervised wolves' log files). A name equal to a default unit is ignored with a warning. The Mac app keeps no workerd log file of its own, so workerd has no source there. */
  logSources?: () => Record<string, LogSource>;
  /** @internal Run `journalctl` with this argv (no shell). Default: execFile. */
  runJournal?: (argv: string[]) => Promise<string>;
  log?: (m: string) => void;
}

export interface CommandRunner {
  /** The kinds this machine can run right now (advertised in hello). */
  supported(): CommandKind[];
  handle(cmd: LinkCmd): Promise<LinkCmdResult>;
  /** Called once `result` has been written to the link. workerd.restart exits here, so the hub always sees the ack first. */
  afterSend(cmd: LinkCmd, result: LinkCmdResult): void;
}

/** After a journal buffer overflow, the second try asks for this many lines (or fewer). */
const JOURNAL_RETRY_LINES = 500;

const ok = (id: string, data?: unknown): LinkCmdResult => ({ t: "cmd.result", id, ok: true, ...(data !== undefined ? { data } : {}) });
const fail = (id: string, code: CommandResultCode, message: string): LinkCmdResult => ({ t: "cmd.result", id, ok: false, code, message });

/** `systemctl` with this argv, no shell (update.run). A failure to run it at all is a non-zero code. */
export function execSystemctl(argv: string[]): Promise<{ code: number; stdout: string; stderr?: string }> {
  return new Promise((resolve) => {
    execFile("systemctl", argv, { timeout: 10_000, windowsHide: true }, (err, stdout, stderr) =>
      resolve({
        code: err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 1) : 0,
        stdout: String(stdout ?? ""),
        stderr: String(stderr ?? ""),
      }),
    );
  });
}

function execJournal(argv: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("journalctl", argv, { maxBuffer: 4 * 1024 * 1024, timeout: 10_000, windowsHide: true }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

/** The last `maxBytes` of a file as text. `cut` is true when the file was bigger than the window (the partial first line is dropped). */
async function readTail(file: string, maxBytes: number): Promise<{ text: string; cut: boolean }> {
  const fh = await open(file, "r");
  try {
    const size = (await fh.stat()).size;
    const len = Math.min(size, maxBytes);
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, size - len);
    const cut = size > len;
    let text = buf.toString("utf8");
    if (cut) {
      const nl = text.indexOf("\n");
      text = nl === -1 ? "" : text.slice(nl + 1);
    }
    return { text, cut };
  } finally {
    await fh.close();
  }
}

/** The last `n` lines of `text` that fit in COMMAND_LOGS_MAX_BYTES; lines are untouched. `truncated` when the byte cap dropped any. One backward pass over the bytes; a single oversized line is cut on a UTF-8 boundary. */
export function capLines(text: string, n: number): LogsData {
  const buf = Buffer.from(text, "utf8");
  let end = buf.length;
  if (end && buf[end - 1] === 10) end--;
  if (end === 0) return { lines: [], truncated: false };
  let start = 0;
  let seen = 0;
  for (let i = end - 1; i >= 0; i--) {
    if (buf[i] === 10 && ++seen === n) {
      start = i + 1;
      break;
    }
  }
  let truncated = false;
  if (end - start > COMMAND_LOGS_MAX_BYTES) {
    truncated = true;
    const cut = end - COMMAND_LOGS_MAX_BYTES;
    const nl = buf.indexOf(10, cut - 1);
    if (nl !== -1 && nl + 1 < end) start = nl + 1;
    else {
      start = cut;
      while (start < end && (buf[start]! & 0xc0) === 0x80) start++; // do not start inside a multi-byte character
    }
  }
  return { lines: buf.subarray(start, end).toString("utf8").split("\n"), truncated };
}

export function createCommandRunner(o: CommandRunnerOptions = {}): CommandRunner {
  const platform = o.platform ?? process.platform;
  const log = o.log ?? (() => {});
  const warnedShadow = new Set<string>();
  let restartingSelf = false;

  async function logsFetch(id: string, args: { service: string; lines: number }): Promise<LinkCmdResult> {
    const extra = o.logSources?.() ?? {};
    const isDefault = Object.hasOwn(DEFAULT_LOG_UNITS, args.service);
    if (isDefault && Object.hasOwn(extra, args.service) && !warnedShadow.has(args.service)) {
      warnedShadow.add(args.service);
      log(`logs.fetch: ignoring a wolf log source named ${args.service}; it would shadow the machine's ${args.service} unit`);
    }
    const src: LogSource | undefined = isDefault
      ? platform === "linux"
        ? { unit: DEFAULT_LOG_UNITS[args.service] }
        : undefined
      : Object.hasOwn(extra, args.service)
        ? extra[args.service]
        : undefined;
    if (!src || (!src.file && !(platform === "linux" && src.unit)))
      return fail(id, "unknown_service", `no log for ${args.service.slice(0, 40)} on this machine`);
    if (src.unit && platform === "linux") {
      const run = o.runJournal ?? execJournal;
      const read = (n: number) => run(["-u", src.unit!, "-n", String(n), "--no-pager"]);
      const overflowed = (e: unknown) => (e as { code?: string }).code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
      try {
        return ok(id, capLines(await read(args.lines), args.lines));
      } catch (e) {
        if (!overflowed(e)) return fail(id, "internal", "could not read the journal");
        // journalctl prints oldest first, so the partial output of an overflow holds the OLDEST lines. Ask again for fewer lines to get the newest.
        const n = Math.min(args.lines, JOURNAL_RETRY_LINES);
        let cause: unknown = e;
        try {
          if (n < args.lines) return ok(id, { ...capLines(await read(n), n), truncated: true });
        } catch (e2) {
          if (!overflowed(e2)) return fail(id, "internal", "could not read the journal");
          cause = e2;
        }
        // Last resort: the partial output of the overflow, minus its last line, which the buffer cut off mid-line.
        const partial = (cause as { stdout?: unknown }).stdout;
        if (typeof partial !== "string") return fail(id, "internal", "could not read the journal");
        const nl = partial.lastIndexOf("\n");
        return ok(id, { ...capLines(nl === -1 ? "" : partial.slice(0, nl), args.lines), truncated: true });
      }
    }
    try {
      const t = await readTail(src.file!, COMMAND_LOGS_MAX_BYTES * 2);
      const data = capLines(t.text, args.lines);
      return ok(id, { lines: data.lines, truncated: data.truncated || t.cut });
    } catch {
      return fail(id, "internal", "log file not readable"); // fixed text: no path, no errno
    }
  }

  let updateStarting = false;
  function runBundleUpdate(id: string, up: Updater, args: { channel?: "stable" | "main"; force?: boolean; clearFailed?: boolean }): LinkCmdResult {
    const r = up.run({
      ...(args.channel ? { channel: args.channel } : {}),
      ...(args.force ? { force: true } : {}),
      ...(args.clearFailed ? { clearFailed: true } : {}),
      trigger: args.channel ? "channel" : "button",
    });
    log(`update.run: ${r.ok ? "started" : r.code}`);
    return r.ok ? ok(id, { started: r.started }) : fail(id, r.code, r.message);
  }

  /** Root host, one update path: idle check, request file, then the polkit-allowed start of the oneshot. */
  async function runRootBundleUpdate(
    id: string,
    kind: "run" | "rollback",
    args: { channel?: unknown; force?: unknown; clearFailed?: unknown },
    ru: NonNullable<CommandRunnerOptions["rootUpdate"]>,
  ): Promise<LinkCmdResult> {
    if (updateStarting) return fail(id, "update_busy", "an update is already starting");
    updateStarting = true;
    try {
      const unit = rootUpdateUnit(kind);
      const state = await ru
        .systemctl(["show", "wolfpack-update@run.service", "wolfpack-update@rollback.service", "-p", "ActiveState", "--value"])
        .catch(() => null);
      if (state && state.code === 0 && state.stdout.split("\n").some((l) => l.trim() === "activating" || l.trim() === "active"))
        return fail(id, "update_busy", "an update is already running");
      if (kind === "run") {
        if (args.channel !== undefined && args.channel !== "stable" && args.channel !== "main")
          return fail(id, "invalid_args", "channel must be stable or main");
        const force = args.force === true;
        if (!force && !(await ru.wolvesIdle())) return fail(id, "update_busy", "a wolf is running; wait for it to finish or force the update");
        writeUpdateRequest(ru.stateDir, {
          channel: (args.channel as "stable" | "main" | undefined) ?? ru.channel(),
          force,
          clearFailed: args.clearFailed === true,
        });
      }
      const r = await ru.systemctl(["--no-ask-password", "--no-block", "start", unit]);
      log(`update.${kind}: ${unit} ${r.code === 0 ? "started" : `FAILED (exit ${r.code})`}`);
      return r.code === 0
        ? ok(id, { started: true })
        : fail(id, "update_failed", `systemctl exited ${r.code}${r.stderr?.trim() ? `: ${r.stderr.trim().slice(0, 300)}` : ""}`);
    } finally {
      updateStarting = false;
    }
  }

  /** Starts the host's Update now / Retry units (deploy/auto-update/; polkit allows exactly these starts). Fixed names only: nothing from the request is a shell string. */
  async function runUpdate(
    id: string,
    args: { component?: unknown; clearFailed?: boolean },
    upd: NonNullable<CommandRunnerOptions["update"]>,
  ): Promise<LinkCmdResult> {
    const { systemctl } = upd;
    const { component } = args;
    if (component !== undefined && !(UPDATE_COMPONENTS as readonly unknown[]).includes(component)) return fail(id, "internal", "unknown component");
    const kind = args.clearFailed === true ? "retry" : "now";
    const unit = component === undefined ? `wolfpack-auto-update-${kind}.service` : `wolfpack-auto-update-${kind}@${component as string}.service`;
    if (updateStarting) return fail(id, "update_busy", "an update is already starting");
    updateStarting = true;
    try {
      // A oneshot unit is `activating` while it runs: the all-units run, the retry run or this component's run.
      const watch = ["wolfpack-auto-update-now.service", "wolfpack-auto-update-retry.service", unit];
      // Read together, each with its own timeout (a read that hangs or fails counts as not busy), so the check fits the hub's 8 s ack.
      const limit = upd.showTimeoutMs ?? 2000;
      const states = await Promise.all(
        watch.map((u) => {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const timeout = new Promise<null>((res) => (timer = setTimeout(() => res(null), limit)));
          return Promise.race([systemctl(["show", u, "-p", "ActiveState", "--value"]).catch(() => null), timeout]).finally(() => clearTimeout(timer));
        }),
      );
      if (states.some((s) => s && s.code === 0 && s.stdout.trim() === "activating")) return fail(id, "update_busy", "an update is already running");
      const r = await systemctl(["--no-ask-password", "--no-block", "start", unit]);
      log(`update.run: ${unit} ${r.code === 0 ? "started" : `FAILED (exit ${r.code})`}`);
      return r.code === 0
        ? ok(id, { unit })
        : fail(id, "update_failed", `systemctl exited ${r.code}${r.stderr?.trim() ? `: ${r.stderr.trim().slice(0, 300)}` : ""}`);
    } finally {
      updateStarting = false;
    }
  }

  return {
    supported: () => [
      "logs.fetch",
      ...(o.wolves ? (["wolves.restart"] as const) : []),
      ...(o.restartSelf ? (["workerd.restart"] as const) : []),
      ...(o.keys && o.hostId ? (["key.set", "key.remove"] as const) : []),
      ...(o.updater || o.rootUpdate ? (["update.run", "update.rollback"] as const) : o.update ? (["update.run"] as const) : []),
      // update.apply stays on root hosts until the systemd-system adapter lands (then it folds into update.run).
      ...(o.update ? (["update.apply"] as const) : []),
      ...(o.observations ? (["observations.flush"] as const) : []),
      ...(o.graduation ? (["graduation.busy"] as const) : []),
      ...(o.graduation?.promote ? (["graduation.promote"] as const) : []),
      ...(o.loops ? (["loop.run", ...(o.loops.draft ? (["loop.draft"] as const) : [])] as const) : []),
      ...(o.subscription ? (["subscription.get", "subscription.set"] as const) : []),
      ...(o.keyUses ? (["key.uses"] as const) : []),
    ],
    afterSend(cmd, result) {
      if (cmd.kind === "workerd.restart" && result.ok && o.restartSelf) {
        const { stop, exit, fallbackMs = 10_000 } = o.restartSelf;
        if (restartingSelf) return; // a second workerd.restart while one is under way: one stop, one exit
        restartingSelf = true;
        log("workerd.restart: ack sent; stopping, then exiting for the supervisor to restart");
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          exit(WORKERD_RESTART_EXIT_CODE);
        };
        const timer = setTimeout(finish, fallbackMs); // stop hung: leave anyway
        stop()
          .catch(() => {})
          .then(finish);
      }
    },
    async handle(cmd) {
      try {
        if (cmd.kind === "logs.fetch") return await logsFetch(cmd.id, cmd.args as { service: string; lines: number });
        if (cmd.kind === "wolves.restart" && o.wolves) {
          const r = await restartWolves(o.wolves, (cmd.args as { wolf?: string }).wolf ? [(cmd.args as { wolf: string }).wolf] : undefined);
          return r.ok ? { ...ok(cmd.id, r.data), ...(r.message ? { message: r.message } : {}) } : { ...fail(cmd.id, r.code, r.message), data: r.data };
        }
        if ((cmd.kind === "key.set" || cmd.kind === "key.remove") && o.keys && o.hostId) {
          const slot = (cmd.args as { slot: string }).slot;
          let r: KeyResult;
          try {
            if (cmd.kind === "key.remove") r = await o.keys.remove({ slot });
            else if (!cmd.sealed) return fail(cmd.id, "bad_seal", "key.set carried no sealed key");
            else r = await o.keys.set({ slot, sealed: cmd.sealed, hostId: o.hostId, cmdId: cmd.id });
          } catch {
            return fail(cmd.id, "store_failed", "the key store failed"); // never echo the error: it may quote key material
          }
          return r.ok ? ok(cmd.id, r.data) : fail(cmd.id, r.code, r.message ?? r.code);
        }
        if (cmd.kind === "workerd.restart" && o.restartSelf) return ok(cmd.id);
        if (cmd.kind === "observations.flush" && o.observations) {
          const a = cmd.args as { workId: string; wolf: string };
          try {
            return ok(cmd.id, await o.observations.flush(a.wolf, a.workId));
          } catch (e) {
            log(`observations.flush ${a.workId} for ${a.wolf} failed: ${(e as Error).message.split("\n")[0]}`);
            return fail(cmd.id, "internal", "the wolf could not push its observations");
          }
        }
        if (cmd.kind === "graduation.busy" && o.graduation) {
          const a = cmd.args as { workId: string; wolf: string };
          try {
            return ok(cmd.id, await o.graduation.busy(a.wolf, a.workId));
          } catch (e) {
            log(`graduation.busy ${a.workId} for ${a.wolf} failed: ${(e as Error).message.split("\n")[0]}`);
            return fail(cmd.id, "internal", "the wolf could not say whether its thread is busy");
          }
        }
        if (cmd.kind === "loop.run" && o.loops) {
          const a = cmd.args as { workId: string; runId: string; wolf: string; whenBusy: "parallel" | "wait" };
          try {
            return ok(cmd.id, await o.loops.run(a.wolf, { workId: a.workId, runId: a.runId, whenBusy: a.whenBusy }));
          } catch (e) {
            log(`loop.run ${a.workId} for ${a.wolf} failed: ${(e as Error).message.split("\n")[0]}`);
            return ok(cmd.id, { status: "unavailable", reason: "the wolf could not start the run" } satisfies LoopRunReply);
          }
        }
        if (cmd.kind === "loop.draft" && o.loops?.draft) {
          const a = cmd.args as { wolf: string; domain: string; description: string; current?: Record<string, unknown>; timezone?: string };
          try {
            return ok(
              cmd.id,
              await o.loops.draft(a.wolf, {
                domain: a.domain,
                description: a.description,
                ...(a.current ? { current: a.current } : {}),
                ...(a.timezone ? { timezone: a.timezone } : {}),
              }),
            );
          } catch (e) {
            log(`loop.draft for ${a.wolf} failed: ${(e as Error).message.split("\n")[0]}`);
            // The wolf's own "draft failed: <reason>" reaches the owner (the hub trims it); anything else stays generic.
            const why = /draft failed: .*/s.exec((e as Error).message)?.[0];
            return fail(cmd.id, "internal", why ? why.slice(0, 200) : "the wolf could not draft the loop");
          }
        }
        if (cmd.kind === "graduation.promote" && o.graduation?.promote) {
          const a = cmd.args as { workId: string; wolf: string };
          try {
            return ok(cmd.id, await o.graduation.promote(a.wolf, a.workId));
          } catch (e) {
            log(`graduation.promote ${a.workId} for ${a.wolf} failed: ${(e as Error).message.split("\n")[0]}`);
            return fail(cmd.id, "internal", "the wolf could not take the promote");
          }
        }
        if (cmd.kind === "key.uses" && o.keyUses) {
          const a = cmd.args as { provider?: unknown; uses?: unknown };
          const provider = typeof a.provider === "string" ? providerForSlot(a.provider) : undefined;
          const u = a.uses as Record<string, unknown> | null | undefined;
          if (!provider || !u || typeof u !== "object" || Array.isArray(u))
            return fail(cmd.id, "invalid_args", "key.uses needs a known provider and a uses object");
          const uses: Record<string, boolean> = {};
          for (const [cap, v] of Object.entries(u)) {
            if (!(provider.capabilities as readonly string[]).includes(cap) || typeof v !== "boolean")
              return fail(cmd.id, "invalid_args", `key.uses: ${JSON.stringify(cap.slice(0, 20))} is not a use of ${provider.name}`);
            uses[cap] = v;
          }
          const all = readKeyUses(o.keyUses.file);
          all[provider.id] = uses;
          writeKeyUses(o.keyUses.file, all);
          return ok(cmd.id);
        }
        if ((cmd.kind === "subscription.get" || cmd.kind === "subscription.set") && o.subscription) {
          const r: SubscriptionResult =
            cmd.kind === "subscription.get" ? readSubscriptionFile(o.subscription.file) : writeSubscriptionFile(o.subscription.file, cmd.args);
          if (r.ok && cmd.kind === "subscription.set") log(`subscription.set: ${r.data.channel}/${r.data.mode}`);
          return r.ok ? ok(cmd.id, r.data) : fail(cmd.id, r.code, r.message);
        }
        if ((cmd.kind === "update.run" || cmd.kind === "update.rollback") && o.rootUpdate)
          return await runRootBundleUpdate(
            cmd.id,
            cmd.kind === "update.run" ? "run" : "rollback",
            cmd.args as { channel?: unknown; force?: unknown; clearFailed?: unknown },
            o.rootUpdate,
          );
        if (cmd.kind === "update.run" && o.updater)
          return runBundleUpdate(cmd.id, o.updater, cmd.args as { channel?: "stable" | "main"; force?: boolean; clearFailed?: boolean });
        if (cmd.kind === "update.rollback" && o.updater) {
          const r = o.updater.rollback();
          return r.ok ? ok(cmd.id) : fail(cmd.id, r.code, r.message);
        }
        if (cmd.kind === "update.run" && o.update) {
          const a = cmd.args as { channel?: unknown; force?: unknown };
          if (a.channel !== undefined || a.force !== undefined)
            return fail(cmd.id, "unsupported", "channel and force are not supported on this host yet; it updates through the root units");
        }
        if ((cmd.kind === "update.run" || cmd.kind === "update.apply") && o.update)
          return await runUpdate(cmd.id, cmd.args as { component?: unknown; clearFailed?: boolean }, o.update);
        if (cmd.kind === "rotate" || cmd.kind === "update.rollback") return fail(cmd.id, "unsupported", `${cmd.kind} is not implemented on this machine`);
        return fail(cmd.id, "internal", "command not supported on this machine");
      } catch (e) {
        log(`command ${cmd.kind} ${cmd.id} failed: ${(e as Error).message}`);
        return fail(cmd.id, "internal", "the command failed");
      }
    },
  };
}

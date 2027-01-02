/**
 * The updater's state on disk (docs/design/one-update-path.md, Contract): `<root>/update/status.json` and `<root>/update/lock`.
 * workerd presence carries the status through `toUpdateState`.
 */
import { chmodSync, chownSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, openSync, closeSync, writeSync } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import type { UpdateState } from "@wolfpack/client/runtime";

const UPDATE_STATES = [
  "idle",
  "checking",
  "downloading",
  "verifying",
  "installing",
  "waiting-idle",
  "restarting",
  "checking-health",
  "healthy",
  "failed",
  "rolled-back",
] as const;
type UpdaterState = (typeof UPDATE_STATES)[number];
export type UpdateTrigger = "button" | "auto" | "channel" | "rollback";

export type WaitingOn = NonNullable<UpdateState["waitingOn"]>[number];

export interface UpdateStatus {
  schema: 1;
  state: UpdaterState;
  trigger: UpdateTrigger | null;
  channel: "stable" | "main" | null;
  from: string | null;
  to: string | null;
  step: string | null;
  error: string | null;
  /** Machine-readable failure kind (manifest, network, checksum, tar, version, spawn, rollback-unhealthy...). Auto-update ignores the transient ones. */
  errorCode?: string | null;
  rolledBack: boolean;
  /** The watchdog launch that owns this restart (see WatchdogConfig.job). */
  job?: string | null;
  pendingIdle: boolean;
  waitingOn?: WaitingOn[];
  waitingMore?: number;
  waitingUntil?: string;
  waitJob?: string;
  blocked?: UpdateState["blocked"] | null;
  startedAt: string | null;
  updatedAt: string;
}

export const updateDir = (root: string): string => path.join(root, "update");
const statusFile = (root: string): string => path.join(updateDir(root), "status.json");
export const lockFile = (root: string): string => path.join(updateDir(root), "lock");

export function idleStatus(now: number): UpdateStatus {
  return {
    schema: 1,
    state: "idle",
    trigger: null,
    channel: null,
    from: null,
    to: null,
    step: null,
    error: null,
    errorCode: null,
    rolledBack: false,
    pendingIdle: false,
    startedAt: null,
    updatedAt: new Date(now).toISOString(),
  };
}

/** The saved status, or undefined when there is none or it is unreadable. */
export function readStatus(root: string): UpdateStatus | undefined {
  try {
    const s = JSON.parse(readFileSync(statusFile(root), "utf8")) as UpdateStatus;
    return s && s.schema === 1 && (UPDATE_STATES as readonly string[]).includes(s.state) ? s : undefined;
  } catch {
    return undefined;
  }
}

/** Merge `patch` over the saved status and replace the file atomically. */
export function writeStatus(root: string, patch: Partial<UpdateStatus>, now: number = Date.now(), readerGid?: number): UpdateStatus {
  const next: UpdateStatus = { ...(readStatus(root) ?? idleStatus(now)), ...patch, updatedAt: new Date(now).toISOString() };
  mkdirSync(updateDir(root), { recursive: true, mode: 0o755 });
  const tmp = `${statusFile(root)}.${process.pid}.tmp`;
  const named = next.waitingOn?.some((w) => w.what || w.title);
  const mode = !named ? 0o644 : readerGid === undefined ? 0o600 : 0o640;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode });
  if (named && readerGid !== undefined) chownSync(tmp, -1, readerGid);
  chmodSync(tmp, mode);
  renameSync(tmp, statusFile(root));
  return next;
}

/** Longer than the idle wait (30 min) plus a download, so a live update never loses its lock to a second one. */
const LOCK_STALE_MS = 3 * 60 * 60_000;
/** The updater is watching the restart (the watchdog heartbeats every few seconds); a status older than this with no heartbeat means the watchdog died. */
export const WATCHDOG_STALE_MS = 60_000;
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};
const lockToken = randomBytes(6).toString("hex");

/**
 * Takes `<root>/update/lock` (exclusive create). A lock whose process is gone, or older than LOCK_STALE_MS, is taken over by renaming it to a unique
 * name (so two contenders cannot both delete the live replacement). Returns a release function (removes the lock only if it is still ours), or undefined when held.
 */
export function acquireLock(root: string, now: number = Date.now()): (() => void) | undefined {
  mkdirSync(updateDir(root), { recursive: true, mode: 0o755 });
  const file = lockFile(root);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = openSync(file, "wx", 0o644);
      writeSync(fd, JSON.stringify({ pid: process.pid, at: now, token: lockToken }));
      closeSync(fd);
      return () => {
        try {
          const l = JSON.parse(readFileSync(file, "utf8")) as { pid?: number; token?: string };
          if (l.pid === process.pid && l.token === lockToken) rmSync(file, { force: true });
        } catch {
          /* gone or replaced */
        }
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      let seen = "";
      try {
        seen = readFileSync(file, "utf8");
        const l = JSON.parse(seen) as { pid?: number; at?: number };
        const fresh = now - (l.at ?? 0) < LOCK_STALE_MS;
        if (typeof l.pid === "number" && fresh && (l.pid === process.pid || alive(l.pid))) return undefined;
      } catch {
        /* unreadable lock: take it over */
      }
      try {
        const gone = `${file}.stale.${process.pid}.${randomBytes(4).toString("hex")}`;
        renameSync(file, gone);
        // We may have moved a lock someone else created after the stale one went: only the stale file we read may be deleted.
        if (readFileSync(gone, "utf8") !== seen) {
          try {
            linkSync(gone, file); // put it back (fails when yet another lock exists: that one stands)
          } catch {
            /* already replaced */
          }
          rmSync(gone, { force: true });
          return undefined;
        }
        rmSync(gone, { force: true });
      } catch {
        /* someone else took it over first: try the create again */
      }
    }
  }
  return undefined;
}

export function rootStatus(root: string): UpdateStatus | undefined {
  const s = readStatus(root);
  if (s?.state !== "waiting-idle" || s.blocked || lockHeld(root)) return s;
  return { ...s, blocked: "stays", waitingOn: undefined, waitingMore: undefined, waitingUntil: undefined };
}

function lockHeld(root: string): boolean {
  try {
    return alive((JSON.parse(readFileSync(lockFile(root), "utf8")) as { pid: number }).pid);
  } catch {
    return false;
  }
}

/** The status as the console's one UpdateState (presence `updateState`). `phase`/`pendingIdle` let the console say "waiting for idle", "restarting" and "checking health". */
export function toUpdateState(
  s: UpdateStatus | undefined,
  ctx: { host: string; current: string | null; channel: "stable" | "main" | null; auto: boolean; previous?: string | null },
): UpdateState | undefined {
  if (!s) return undefined;
  const waits = s.state === "waiting-idle";
  const blocked = waits ? s.blocked : null;
  const stage = blocked
    ? "available"
    : s.state === "idle"
      ? "idle"
      : s.state === "checking"
        ? "checking"
        : s.state === "downloading" || s.state === "verifying"
          ? "downloading"
          : s.state === "healthy"
            ? "updated"
            : s.state === "failed" || s.state === "rolled-back"
              ? "failed"
              : "installing";
  const phase = !blocked && (s.state === "waiting-idle" || s.state === "restarting" || s.state === "checking-health") ? s.state : undefined;
  const code = s.errorCode ?? s.state;
  return {
    target: "pack",
    host: ctx.host,
    state: stage,
    current: ctx.current,
    latest: s.to,
    progress: null,
    lastCheck: s.updatedAt,
    channel: ctx.channel,
    auto: ctx.auto ? "on" : "off",
    ...(phase ? { phase } : {}),
    ...(s.pendingIdle && !blocked ? { pendingIdle: true } : {}),
    ...(blocked ? { blocked } : {}),
    ...(waits && s.waitingOn?.length ? { waitingOn: s.waitingOn, ...(s.waitingMore ? { waitingMore: s.waitingMore } : {}) } : {}),
    ...(waits && !blocked && s.waitingUntil ? { waitingUntil: s.waitingUntil } : {}),
    previous: ctx.previous ?? null,
    ...(stage === "failed"
      ? {
          error: {
            code,
            message: s.error ?? (s.rolledBack ? "The update did not come up healthy and was rolled back." : "The update failed."),
            retryable: code !== "rollback-unhealthy" && code !== "downgrade-refused",
          },
        }
      : {}),
  };
}

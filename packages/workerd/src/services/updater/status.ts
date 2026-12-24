/**
 * The updater's state on disk (docs/design/one-update-path.md, Contract): `<root>/update/status.json` and `<root>/update/lock`.
 * workerd presence carries the status through `toUpdateState`.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, openSync, closeSync, writeSync } from "node:fs";
import path from "node:path";
import type { UpdateState } from "@wolfpack/client/runtime";

export const UPDATE_STATES = ["idle", "checking", "downloading", "verifying", "installing", "waiting-idle", "restarting", "checking-health", "healthy", "failed", "rolled-back"] as const;
export type UpdaterState = (typeof UPDATE_STATES)[number];
export type UpdateTrigger = "button" | "auto" | "channel" | "rollback";

export interface UpdateStatus {
  schema: 1;
  state: UpdaterState;
  trigger: UpdateTrigger | null;
  channel: "stable" | "main" | null;
  from: string | null;
  to: string | null;
  step: string | null;
  error: string | null;
  rolledBack: boolean;
  pendingIdle: boolean;
  startedAt: string | null;
  updatedAt: string;
}

export const updateDir = (root: string): string => path.join(root, "update");
export const statusFile = (root: string): string => path.join(updateDir(root), "status.json");
export const lockFile = (root: string): string => path.join(updateDir(root), "lock");

export function idleStatus(now: number): UpdateStatus {
  return { schema: 1, state: "idle", trigger: null, channel: null, from: null, to: null, step: null, error: null, rolledBack: false, pendingIdle: false, startedAt: null, updatedAt: new Date(now).toISOString() };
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
export function writeStatus(root: string, patch: Partial<UpdateStatus>, now: number = Date.now()): UpdateStatus {
  const next: UpdateStatus = { ...(readStatus(root) ?? idleStatus(now)), ...patch, updatedAt: new Date(now).toISOString() };
  mkdirSync(updateDir(root), { recursive: true, mode: 0o755 });
  const tmp = `${statusFile(root)}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o644 });
  renameSync(tmp, statusFile(root));
  return next;
}

const LOCK_STALE_MS = 30 * 60_000;
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** Takes `<root>/update/lock` (exclusive create). A lock whose process is gone, or older than 30 minutes, is replaced. Returns a release function, or undefined when held. */
export function acquireLock(root: string, now: number = Date.now()): (() => void) | undefined {
  mkdirSync(updateDir(root), { recursive: true, mode: 0o755 });
  const file = lockFile(root);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(file, "wx", 0o644);
      writeSync(fd, JSON.stringify({ pid: process.pid, at: now }));
      closeSync(fd);
      return () => rmSync(file, { force: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      try {
        const l = JSON.parse(readFileSync(file, "utf8")) as { pid?: number; at?: number };
        if (typeof l.pid === "number" && l.pid !== process.pid && alive(l.pid) && now - (l.at ?? 0) < LOCK_STALE_MS) return undefined;
        if (l.pid === process.pid && now - (l.at ?? 0) < LOCK_STALE_MS) return undefined;
      } catch {
        /* unreadable lock: replace it */
      }
      rmSync(file, { force: true });
    }
  }
  return undefined;
}

/** The status as the console's one UpdateState (presence `updateState`). */
export function toUpdateState(s: UpdateStatus | undefined, ctx: { host: string; current: string | null; channel: "stable" | "main" | null; auto: boolean }): UpdateState | undefined {
  if (!s) return undefined;
  const stage =
    s.state === "idle" ? "idle"
    : s.state === "checking" ? "checking"
    : s.state === "downloading" || s.state === "verifying" ? "downloading"
    : s.state === "healthy" ? "updated"
    : s.state === "failed" || s.state === "rolled-back" ? "failed"
    : "installing";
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
    ...(stage === "failed"
      ? { error: { code: s.state, message: s.error ?? (s.rolledBack ? "The update did not come up healthy and was rolled back." : "The update failed."), retryable: true } }
      : {}),
  };
}

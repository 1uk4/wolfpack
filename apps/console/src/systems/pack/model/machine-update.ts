// What a machine card's update area shows: one whole-machine Update, the updater's live phase, a wait-for-idle line, a failure with Retry,
// or the reason there is no updater. Pure: the view draws what this returns (docs/design/one-update-path.md).
import type { UpdateState } from "@wolfpack/client/runtime";

export interface MachineUpdateInput {
  online: boolean;
  /** The command kinds the machine advertised. */
  commands: readonly string[];
  /** The machine's updater state from its report (undefined: none reported). */
  state: UpdateState | undefined;
  /** The machine's bundle carries a versions.json (false: source install or an older workerd). */
  bundle: boolean;
  /** This machine's rows that are behind their channel's release. */
  behind: readonly { name: string; current: string | null; available: string | null }[];
  /** The version a rollback would restore; null or absent: nothing to go back to. */
  previous?: string | null;
  /** A command (Update, Retry, Restart now) was accepted and the machine has not reported yet: shown as progress, never as the stale failure. */
  pending?: boolean;
  /** Wolves on the machine running a turn right now. */
  busyWolves: number;
}

export type UpdateArea =
  | { kind: "none" }
  | { kind: "unsupported"; why: string }
  | { kind: "available"; from: string | null; to: string | null; legacy: boolean }
  | { kind: "progress"; label: string; phase: "downloading" | "switching" | "restarting" | "checking" | "healthy" }
  | { kind: "waiting"; wolves: number; on?: string }
  | { kind: "blocked"; on?: string; retries: boolean }
  | { kind: "failed"; code: string; message: string; rolledBack: boolean; retryable: boolean };

const SOURCE_WHY = "No bundle updater here (a source install or an older worker). Update it from that machine.";

function waitingFor(s: UpdateState): string | undefined {
  const list = (s.waitingOn ?? []).map((w) => (w.what ? `${w.wolf}: ${w.what}${w.subagent ? " (sub-agent)" : ""}` : w.wolf)).join("; ");
  return list ? `${list}${s.waitingMore ? ` and ${s.waitingMore} more` : ""}` : undefined;
}

export function updateArea(i: MachineUpdateInput): UpdateArea {
  const can = i.commands.includes("update.run");
  const s = i.state;
  // No update.run: nothing can be sent, whatever state the machine reported.
  if (!can) return { kind: "unsupported", why: i.online ? SOURCE_WHY : "Offline." };
  if (i.pending && (s?.state === "failed" || !s || s.state === "idle" || s.state === "updated" || s.blocked))
    return { kind: "progress", label: "Starting the update", phase: "switching" };
  if (s?.state === "failed" || (s?.state === "idle" && s.error)) {
    const code = s.error?.code ?? "failed";
    // "unhealthy" is the watchdog's went-back-to-the-previous-version code; "rollback-unhealthy" means the previous one failed too.
    return { kind: "failed", code, message: s.error?.message ?? "The update failed.", rolledBack: code === "unhealthy", retryable: s.error?.retryable ?? true };
  }
  const on = s ? waitingFor(s) : undefined;
  if (s?.blocked) return { kind: "blocked", retries: s.blocked === "retries", ...(on ? { on } : {}) };
  if (s?.state === "installing" && (s.pendingIdle || s.phase === "waiting-idle")) return { kind: "waiting", wolves: i.busyWolves, ...(on ? { on } : {}) };
  if (s?.state === "downloading") return { kind: "progress", label: "Downloading and verifying", phase: "downloading" };
  if (s?.state === "installing")
    return s.phase === "restarting"
      ? { kind: "progress", label: "Restarting", phase: "restarting" }
      : s.phase === "checking-health"
        ? { kind: "progress", label: "Checking it is healthy", phase: "checking" }
        : { kind: "progress", label: "Switching to the new version", phase: "switching" };
  if (s?.state === "updated") return { kind: "progress", label: "Healthy on the new version", phase: "healthy" };
  // An older worker (no bundle updater) still advertises update.run: {} is its "update everything" (no component = every unit; clearFailed = retry).
  const row = i.behind.find((b) => b.name === "workerd") ?? i.behind[0];
  return row ? { kind: "available", from: row.current, to: row.available, legacy: !i.bundle } : { kind: "none" };
}

/** Switching main to stable normally installs an older bundle (the main build sits above the last stable release); the hub has no per-channel version here, so this is the warning rule. */
export const isDowngradeSwitch = (from: string, to: string): boolean => from === "main" && to === "stable";

/** The first `?update=` value names the machine; `machine:components` (the old notice link) still resolves to the machine. */
export const updateArrivalMachine = (v: string): string => v.split(":")[0] ?? "";

/** The Roll back action: its label, or null when no previous version exists or an update is in flight. */
export function rollbackLabel(i: Pick<MachineUpdateInput, "commands" | "previous">, area: UpdateArea): string | null {
  if (!i.previous || !i.commands.includes("update.rollback")) return null;
  return area.kind === "progress" || area.kind === "waiting" || area.kind === "unsupported" ? null : `Roll back to v${i.previous}`;
}

/** The machine that shows the hub's own update rows (machine null): the first hub-role machine by id. With no hub-role machine the rows are dropped. */
export const hubHostId = (machines: readonly { id: string; roles: readonly string[] }[]): string | null =>
  machines
    .filter((m) => m.roles.includes("hub"))
    .map((m) => m.id)
    .sort()[0] ?? null;

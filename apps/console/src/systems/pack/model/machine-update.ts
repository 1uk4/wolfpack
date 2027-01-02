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
  now?: number;
}

export interface WaitText {
  head: string[];
  wolves: string[];
  notes: string[];
}

export type UpdateArea =
  | { kind: "none" }
  | { kind: "unsupported"; why: string }
  | { kind: "available"; from: string | null; to: string | null; legacy: boolean }
  | { kind: "progress"; label: string; phase: "downloading" | "switching" | "restarting" | "checking" | "healthy" }
  | ({ kind: "waiting" } & WaitText)
  | ({ kind: "blocked"; retries: boolean } & WaitText)
  | { kind: "failed"; code: string; message: string; rolledBack: boolean; retryable: boolean };

const SOURCE_WHY = "No bundle updater here (a source install or an older worker). Update it from that machine.";

type Waited = NonNullable<UpdateState["waitingOn"]>[number];

const FORCE = "Restart now interrupts whatever is still running.";
const TOOLS: readonly [RegExp, string][] = [
  [/^bash$/, "a command"],
  [/^(read|grep|find|ls)$/, "a file read"],
  [/^(edit|write)$/, "a file edit"],
  [/^browser_/, "a browser step"],
  [/^task_/, "a work item update"],
  [/^kb_/, "a knowledge base lookup"],
];

function finishing(w: Waited): string {
  const tool = TOOLS.find(([name]) => name.test(w.what ?? ""))?.[1];
  if (!w.kind) return w.what ? `${tool ? `finishing ${tool}` : w.what}${w.subagent ? " (sub-agent)" : ""}` : "";
  const named = w.title ? ` “${w.title}”` : "";
  const work =
    w.kind === "loop"
      ? named
        ? `a run of the loop${named}`
        : "a loop run"
      : `${w.kind === "command" ? "a command" : w.kind === "model" ? "a reply" : (tool ?? "a step")}${named ? ` in${named}` : ""}`;
  return `${w.subagent ? "a sub-agent is " : ""}finishing ${work}`;
}

function wolfLines(s: UpdateState): string[] {
  const wolves = new Map<string, string[]>();
  for (const w of s.waitingOn ?? []) wolves.set(w.wolf, [...(wolves.get(w.wolf) ?? []), finishing(w)].filter(Boolean));
  const lines = [...wolves].map(([wolf, work]) => (work.length ? `${wolf}: ${work.join("; ")}` : wolf));
  const more = s.waitingMore;
  return lines.length && more ? [...lines, `and ${more} more ${more === 1 ? "thing" : "things"} not listed`] : lines;
}

export const waitedOn = (s: UpdateState | undefined): { names: string[]; more: number } => ({
  names: [...new Set(s?.waitingOn?.map((w) => w.wolf))],
  more: s?.waitingMore ?? 0,
});

function clock(iso: string, now: number): string {
  const at = new Date(iso);
  const days = Math.round((new Date(at).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000);
  const time = at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  return `${time}${days === 1 ? " tomorrow" : ""}`;
}

function waitingText(s: UpdateState, busyWolves: number, now: number): WaitText {
  const wolves = wolfLines(s);
  const named = waitedOn(s).names.length;
  const title = named > 1 ? "The wolves are finishing what they are doing:" : s.waitingMore ? "Still being finished:" : "A wolf is finishing what it is doing:";
  const head = wolves.length
    ? [title]
    : [busyWolves > 0 ? `Waiting for ${busyWolves} ${busyWolves === 1 ? "wolf" : "wolves"} to go idle.` : "Waiting for wolves to go idle."];
  const limit = s.waitingUntil ? ` Anything still running at ${clock(s.waitingUntil, now)} is interrupted.` : "";
  return { head, wolves, notes: [`The update then starts by itself.${limit}`, FORCE] };
}

function blockedText(s: UpdateState): WaitText {
  const on = s.waitingOn ?? [];
  const why = on.length ? " because the wolves stayed busy" : "";
  const wolves = wolfLines(s);
  const next =
    s.blocked === "retries"
      ? "It retries by itself within 30 minutes."
      : `Press Update when ${on.length === 1 && !s.waitingMore ? "it finishes" : "they finish"}.`;
  return {
    head: [`The update is still available. It was not installed${why}.`, ...(wolves.length ? ["Still busy:"] : [])],
    wolves,
    notes: [next, FORCE],
  };
}

export const updateFailed = (s: UpdateState | undefined): boolean => s?.state === "failed" || (s?.state === "idle" && s.error !== undefined);

export function updateArea(i: MachineUpdateInput): UpdateArea {
  const can = i.commands.includes("update.run");
  const s = i.state;
  // No update.run: nothing can be sent, whatever state the machine reported.
  if (!can) return { kind: "unsupported", why: i.online ? SOURCE_WHY : "Offline." };
  if (i.pending && (s?.state === "failed" || !s || s.state === "idle" || s.state === "updated" || s.blocked))
    return { kind: "progress", label: "Starting the update", phase: "switching" };
  if (s && updateFailed(s)) {
    const code = s.error?.code ?? "failed";
    // "unhealthy" is the watchdog's went-back-to-the-previous-version code; "rollback-unhealthy" means the previous one failed too.
    return { kind: "failed", code, message: s.error?.message ?? "The update failed.", rolledBack: code === "unhealthy", retryable: s.error?.retryable ?? true };
  }
  if (s?.blocked) return { kind: "blocked", retries: s.blocked === "retries", ...blockedText(s) };
  if (s?.state === "installing" && (s.pendingIdle || s.phase === "waiting-idle"))
    return { kind: "waiting", ...waitingText(s, i.busyWolves, i.now ?? Date.now()) };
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

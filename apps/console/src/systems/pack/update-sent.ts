// The update commands sent from "Update everything" and the Pack header, shared so that either one locks the other. A machine is locked from the
// synchronous claim until its rows say done or failed, or UPDATE_RUN_TIMEOUT_MS passes (a restart still waiting for idle wolves ends the lock there too).
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { PENDING_UPDATE_TIMEOUT_MS } from "./pending-update";
import { runState, UPDATE_RUN_TIMEOUT_MS, type RunState } from "./model/update-all";

export interface SentEntry {
  state: "pending" | "sent" | "error";
  at: number;
  error?: string;
  /** Components that had already failed when this was sent: their old failure is not an answer to it. */
  oldFailed: readonly string[];
}
export interface SentRow {
  machine: string | null;
  name: string;
  available: string | null;
  state: string | null;
}

/** How long a finished machine keeps its Done chip before its entry is cleared. */
const DONE_SHOW_MS = 30_000;
let sent: Record<string, SentEntry> = {};
const listeners = new Set<() => void>();
const publish = (next: Record<string, SentEntry>): void => {
  sent = next;
  listeners.forEach((l) => l());
};
const drop = (machine: string): void => {
  const next = { ...sent };
  delete next[machine];
  publish(next);
};
export const clearAllSent = (): void => publish({});

/** How one machine's send is going, from the command and the machine's rows after it. */
export function sentRun(e: SentEntry, rows: readonly SentRow[]): RunState {
  const age = Date.now() - e.at;
  // Until the machine has had time to report, a failure that was there before the send still reads as running.
  const own =
    age < PENDING_UPDATE_TIMEOUT_MS ? rows.map((r) => (r.state === "failed" && e.oldFailed.includes(r.name) ? { ...r, state: "installing" } : r)) : rows;
  return runState(e.state, own, age);
}

const isRunning = (e: SentEntry, rows: readonly SentRow[]): boolean => ["queued", "running"].includes(sentRun(e, rows));
const rowsOf = (rows: readonly SentRow[], machine: string) => rows.filter((r) => r.machine === machine);

/** Takes the machine for one send. False: an update sent to it is still running, so nothing may be sent. */
export function claimMachine(machine: string, rows: readonly SentRow[]): boolean {
  const e = sent[machine];
  const own = rowsOf(rows, machine);
  if (e && isRunning(e, own)) return false;
  publish({ ...sent, [machine]: { state: "pending", at: Date.now(), oldFailed: own.filter((r) => r.state === "failed").map((r) => r.name) } });
  return true;
}

/** The hub answered the command of a claimed machine. */
export function answered(machine: string, error?: string): void {
  const e = sent[machine];
  if (e) publish({ ...sent, [machine]: { ...e, state: error === undefined ? "sent" : "error", at: Date.now(), ...(error === undefined ? {} : { error }) } });
}

export const useSentState = (): Record<string, SentEntry> =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    () => sent,
    () => sent,
  );

/** The locked machines as these rows show them. Also clears finished entries and re-renders when a lock times out. `ready`: the rows are loaded. */
export function useSentLocks(rows: readonly SentRow[], ready: boolean): ReadonlySet<string> {
  const entries = useSentState();
  useEffect(() => {
    if (!ready) return;
    const timers = Object.entries(entries).flatMap(([id, e]) => {
      const run = sentRun(e, rowsOf(rows, id));
      if (run === "done") return [setTimeout(() => drop(id), DONE_SHOW_MS)];
      if (run !== "running") return [];
      return [setTimeout(() => publish({ ...sent }), Math.max(0, e.at + UPDATE_RUN_TIMEOUT_MS - Date.now()) + 1)];
    });
    return () => timers.forEach(clearTimeout);
  }, [entries, rows, ready]);
  return useMemo(
    () =>
      new Set(
        Object.entries(entries)
          .filter(([id, e]) => isRunning(e, rowsOf(rows, id)))
          .map(([id]) => id),
      ),
    [entries, rows],
  );
}

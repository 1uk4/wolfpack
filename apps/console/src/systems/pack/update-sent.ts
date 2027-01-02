// The update commands sent from "Update everything" and the Pack header, shared so that either one locks the other. A machine is locked from the
// synchronous claim until its rows say done or failed, or UPDATE_RUN_TIMEOUT_MS passes (a restart still waiting for idle wolves ends the lock there too).
// A command not yet answered has the same cap: its request may still be delivered, so the shorter PENDING_UPDATE_TIMEOUT_MS would invite a second send.
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { PENDING_UPDATE_TIMEOUT_MS } from "./pending-update";
import { runState, UPDATE_RUN_TIMEOUT_MS, type RunState } from "./model/update-all";

export interface SentEntry {
  state: "pending" | "sent" | "error";
  at: number;
  /** Names the claim, so a late answer to an expired one cannot touch a newer send. */
  claim: number;
  error?: string;
  waited?: boolean;
  /** Components that had already failed when this was sent: their old failure is not an answer to it. */
  oldFailed: readonly string[];
}
export interface SentRow {
  machine: string | null;
  name: string;
  available: string | null;
  state: string | null;
}

const WAIT_LIMIT_MS = 30 * 60_000;
/** How long a finished machine keeps its Done chip before its entry is cleared. */
const DONE_SHOW_MS = 30_000;
let sent: Record<string, SentEntry> = {};
let claims = 0;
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
/** Forgets a rejected command's error: something newer was sent to the machine. */
export const clearSentError = (machine: string): void => {
  if (sent[machine]?.state === "error") drop(machine);
};
export const clearAllSent = (): void => publish({});

/** How one machine's send is going, from the command and the machine's rows after it. */
export function sentRun(e: SentEntry, rows: readonly SentRow[]): RunState {
  const age = Date.now() - e.at;
  if (e.state === "pending" && age > UPDATE_RUN_TIMEOUT_MS) return "failed";
  // Until the machine has had time to report, a failure that was there before the send still reads as running.
  const own =
    age < PENDING_UPDATE_TIMEOUT_MS ? rows.map((r) => (r.state === "failed" && e.oldFailed.includes(r.name) ? { ...r, state: "installing" } : r)) : rows;
  return runState(e.state, own, e.waited ? age - WAIT_LIMIT_MS : age);
}

const isRunning = (e: SentEntry, rows: readonly SentRow[]): boolean => ["queued", "running"].includes(sentRun(e, rows));
const rowsOf = (rows: readonly SentRow[], machine: string) => rows.filter((r) => r.machine === machine);

/** Takes the machine for one send and returns the claim to answer. Null: an update sent to it is still running, so nothing may be sent. */
export function claimMachine(machine: string, rows: readonly SentRow[]): number | null {
  const e = sent[machine];
  const own = rowsOf(rows, machine);
  if (e && isRunning(e, own)) return null;
  const claim = ++claims;
  publish({ ...sent, [machine]: { state: "pending", at: Date.now(), claim, oldFailed: own.filter((r) => r.state === "failed").map((r) => r.name) } });
  return claim;
}

export function noteWaiting(machine: string): void {
  const e = sent[machine];
  if (e && !e.waited) publish({ ...sent, [machine]: { ...e, waited: true } });
}

/** Whether a claim whose command has not gone out yet may still send it: not expired and not replaced. */
export function holdsClaim(machine: string, claim: number): boolean {
  const e = sent[machine];
  return e?.claim === claim && sentRun(e, []) === "queued";
}

/** The hub answered the command of a claimed machine. An answer to a replaced claim is ignored. */
export function answered(machine: string, claim: number, error?: string): void {
  const e = sent[machine];
  if (e?.claim !== claim) return;
  publish({ ...sent, [machine]: { ...e, state: error === undefined ? "sent" : "error", at: Date.now(), ...(error === undefined ? {} : { error }) } });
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
    const wake = (at: number) => setTimeout(() => publish({ ...sent }), Math.max(0, at - Date.now()) + 1);
    const timers = Object.entries(entries).flatMap(([id, e]) => {
      const own = rowsOf(rows, id);
      const workerd = own.filter((r) => r.name === "workerd");
      const upToDate = (workerd.length ? workerd : own).every((r) => r.available === null && r.state !== "failed" && r.state !== "installing");
      if (e.state === "error" && upToDate) return [setTimeout(() => drop(id), 0)];
      const run = sentRun(e, own);
      if (run === "done") return [setTimeout(() => drop(id), DONE_SHOW_MS)];
      if (run === "failed") return [];
      // An old failure counts again from PENDING_UPDATE_TIMEOUT_MS on, with nothing else changing.
      const oldEnds = e.at + PENDING_UPDATE_TIMEOUT_MS;
      return [wake(e.at + UPDATE_RUN_TIMEOUT_MS + (e.waited ? WAIT_LIMIT_MS : 0)), ...(e.oldFailed.length > 0 && oldEnds > Date.now() ? [wake(oldEnds)] : [])];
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

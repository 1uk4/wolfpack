"use client";
// "Update everything" (settings header) and the pending-update badge (Settings sidebar). Progress per machine is kept in a small shared store so
// the machine cards show queued / running / done / failed; `running` and `done` come from the hub's updates rows, which the cards already poll.
import { useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from "react";
import { useWritesEnabled } from "../../../shared/app/app";
import { useNoticed } from "../../../shared/query/hooks";
import { ConfirmButton } from "../../../shared/ui/page";
import { useMachines, useRunUpdate, useUpdatesView } from "../hooks";
import { pendingCount, updateAllLabel, updateTargets, type RunState } from "../model/update-all";

type Sent = "pending" | "sent" | "error";
export interface SentEntry {
  state: Sent;
  at: number;
  error?: string;
}
/** How long a finished machine keeps its Done chip before its entry is cleared. */
const DONE_SHOW_MS = 30_000;
let sent: Record<string, SentEntry> = {};
const listeners = new Set<() => void>();
const setSent = (machine: string, v: { state: Sent; error?: string } | null): void => {
  const next = { ...sent };
  if (v === null) delete next[machine];
  else next[machine] = { ...v, at: Date.now() };
  sent = next;
  listeners.forEach((l) => l());
};
/** The command state of each machine in the current Update everything run. */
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

export const RUN_LABEL: Record<RunState, string> = { queued: "Queued", running: "Running", done: "Done", failed: "Failed" };

/** The number of pending updates on machines Update everything acts on, for the sidebar badge. Nothing when none or while loading. */
export function PendingBadge(): ReactNode {
  const u = useUpdatesView().data;
  const m = useMachines().data;
  const n = u && m ? pendingCount(m.machines, u.components) : 0;
  if (n === 0) return null;
  return (
    <span aria-label={`${n} updates pending`} className="rounded-full bg-primary px-1.5 text-[11px] font-medium text-primary-foreground">
      {n}
    </span>
  );
}

export function UpdateEverything(): ReactNode {
  const upd = useUpdatesView();
  const machines = useMachines();
  const writes = useWritesEnabled();
  const update = useNoticed(useRunUpdate());
  const running = useRef(false);
  const rows = useMemo(() => upd.data?.components ?? [], [upd.data]);
  const list = machines.data?.machines ?? [];
  const targets = updateTargets(list, rows);
  const n = pendingCount(list, rows);
  const offline = upd.error !== null || machines.error !== null || list.length === 0;
  const reason = !writes
    ? "Changes are turned off."
    : offline
      ? "The hub is offline."
      : n === 0
        ? "Nothing to update."
        : targets.length === 0
          ? "No online machine can update right now."
          : undefined;
  const entries = useSentState();
  // A machine that finished (nothing pending, nothing installing) keeps its Done chip briefly, then its entry is cleared.
  useEffect(() => {
    const timers = Object.entries(entries)
      .filter(([id, e]) => {
        const own = rows.filter((r) => r.machine === id);
        return e.state === "sent" && !own.some((r) => r.available !== null || r.state === "installing");
      })
      .map(([id]) => setTimeout(() => setSent(id, null), DONE_SHOW_MS));
    return () => timers.forEach(clearTimeout);
  }, [entries, rows]);
  const go = async () => {
    if (running.current) return;
    running.current = true;
    try {
      for (const m of targets) setSent(m, { state: "pending" });
      for (const m of targets) {
        try {
          await update.run({ machine: m }, `Update of every component started on ${m}.`);
          setSent(m, { state: "sent" });
        } catch (e) {
          setSent(m, { state: "error", error: e instanceof Error ? e.message : "The update command failed." });
        }
      }
    } finally {
      running.current = false;
    }
  };
  const lab = updateAllLabel(n);
  if (!lab.clickable && !offline) return <span className="text-sm text-muted-foreground">{lab.label}</span>;
  return (
    <ConfirmButton
      danger={false}
      label={lab.label}
      confirmLabel={`Update ${targets.join(", ")} (${n})?`}
      title={reason}
      disabled={reason !== undefined || update.busy}
      onConfirm={() => void go()}
    />
  );
}

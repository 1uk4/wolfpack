"use client";
// "Update everything" (settings header) and the pending-update badge (Settings sidebar). Progress per machine is kept in a small shared store so
// the machine cards show queued / running / done / failed; `running` and `done` come from the hub's updates rows, which the cards already poll.
import { useSyncExternalStore, type ReactNode } from "react";
import { useWritesEnabled } from "../../../shared/app/app";
import { useNoticed } from "../../../shared/query/hooks";
import { Button } from "../../../shared/ui/page";
import { useMachines, useRunUpdate, useUpdatesView } from "../hooks";
import { pendingCount, updateTargets, type RunState } from "../model/update-all";

type Sent = "pending" | "sent" | "error";
let sent: Record<string, Sent> = {};
const listeners = new Set<() => void>();
const setSent = (machine: string, v: Sent | null): void => {
	const next = { ...sent };
	if (v === null) delete next[machine]; else next[machine] = v;
	sent = next;
	listeners.forEach((l) => l());
};
/** The command state of each machine in the current Update everything run. */
export const useSentState = (): Record<string, Sent> => useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => sent, () => sent);

export const RUN_LABEL: Record<RunState, string> = { queued: "Queued", running: "Running", done: "Done", failed: "Failed" };

/** The number of pending updates, for the sidebar badge. Nothing when none or while loading. */
export function PendingBadge(): ReactNode {
	const u = useUpdatesView().data;
	const n = u ? pendingCount(u.components) : 0;
	if (n === 0) return null;
	return <span aria-label={`${n} updates pending`} className="rounded-full bg-primary px-1.5 text-[11px] font-medium text-primary-foreground">{n}</span>;
}

export function UpdateEverything(): ReactNode {
	const upd = useUpdatesView();
	const machines = useMachines();
	const writes = useWritesEnabled();
	const update = useNoticed(useRunUpdate());
	const rows = upd.data?.components ?? [];
	const list = machines.data?.machines ?? [];
	const n = pendingCount(rows);
	const targets = updateTargets(list, rows);
	const offline = upd.error !== null || machines.error !== null || list.length === 0;
	const reason = !writes ? "Changes are turned off." : offline ? "The hub is offline." : n === 0 ? "Nothing to update." : targets.length === 0 ? "No online machine can update right now." : undefined;
	const go = async () => {
		for (const m of targets) setSent(m, "pending");
		for (const m of targets) {
			try { await update.run({ machine: m }, `Update of every component started on ${m}.`); setSent(m, "sent"); } catch { setSent(m, "error"); }
		}
	};
	return <Button disabled={reason !== undefined || update.busy} title={reason} onClick={() => void go()}>{`Update everything (${n})`}</Button>;
}

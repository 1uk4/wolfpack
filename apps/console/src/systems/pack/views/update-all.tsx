"use client";
// "Update everything" (settings header) and the pending-update badge (Settings sidebar). Progress per machine is kept in a small shared store
// (../update-sent) so the machine cards show queued / running / done / failed; `running` and `done` come from the hub's updates rows.
import { useMemo, type ReactNode } from "react";
import { useWritesEnabled } from "../../../shared/app/app";
import { Button, ConfirmButton } from "../../../shared/ui/page";
import { useMachines, useRunUpdate, useUpdatesView } from "../hooks";
import { answered, claimMachine, holdsClaim, useSentLocks } from "../update-sent";
import { pendingCount, updateAllLabel, updateTargets, type RunState } from "../model/update-all";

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
  const update = useRunUpdate();
  const rows = useMemo(() => upd.data?.components ?? [], [upd.data]);
  const locked = useSentLocks(rows, upd.data !== undefined);
  const list = (machines.data?.machines ?? []).filter((m) => !locked.has(m.id));
  const targets = updateTargets(list, rows);
  const n = pendingCount(list, rows);
  const offline = upd.error !== null || machines.error !== null || (machines.data?.machines.length ?? 0) === 0;
  const reason = !writes
    ? "Changes are turned off."
    : offline
      ? "The hub is offline."
      : n === 0
        ? "Nothing to update."
        : targets.length === 0
          ? "No online machine can update right now."
          : undefined;
  const go = async () => {
    // Claim all first, so neither this button nor the sidebar footer can send to them while the commands go out one by one.
    const claimed = targets.flatMap((id) => {
      const claim = claimMachine(id, rows);
      return claim === null ? [] : [{ id, claim }];
    });
    for (const { id, claim } of claimed) {
      // Behind a request that hung, this claim may have expired and the machine been sent to from elsewhere.
      if (!holdsClaim(id, claim)) continue;
      // `run` never rejects: a refusal is in its outcome. The machine's card shows the message.
      const o = await update.run({ machine: id });
      answered(id, claim, o.ok ? undefined : o.error.message);
    }
  };
  if (locked.size > 0 || (n === 0 && rows.some((r) => r.state === "installing")))
    return (
      <Button disabled busy>
        Updating…
      </Button>
    );
  const lab = updateAllLabel(n);
  if (!lab.clickable && !offline) return <span className="text-sm text-muted-foreground">{lab.label}</span>;
  return (
    <ConfirmButton
      danger={false}
      label={lab.label}
      confirmLabel={`Confirm: update ${targets.length} machine${targets.length === 1 ? "" : "s"}`}
      confirmTitle={targets.join(", ")}
      title={reason}
      disabled={reason !== undefined}
      onConfirm={() => void go()}
    />
  );
}

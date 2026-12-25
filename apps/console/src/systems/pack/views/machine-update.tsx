"use client";
// A machine card's update area: one whole-machine Update, the updater's live phase, waiting for idle wolves (Restart now), failure (Retry),
// Roll back, or why there is no updater. The model decides what shows (../model/machine-update.ts); this only draws it.
import type { ReactNode } from "react";
import { useNoticed } from "../../../shared/query/hooks";
import { Chip, ConfirmButton } from "../../../shared/ui/page";
import { Loader2 } from "lucide-react";
import { useRollbackMachine, useRunMachineUpdate } from "../hooks";
import { rollbackLabel, updateArea, type MachineUpdateInput } from "../model/machine-update";
import { Notice } from "./notice";

const line = "flex min-h-[42px] flex-wrap items-center gap-2 border-t border-border px-3.5 py-2 text-sm";

export function MachineUpdateArea({
  machine,
  input,
  writes,
  focused,
}: {
  machine: string;
  input: MachineUpdateInput;
  writes: boolean;
  focused: boolean;
}): ReactNode {
  const run = useNoticed(useRunMachineUpdate());
  const rollback = useNoticed(useRollbackMachine());
  const area = updateArea(input);
  const off = !writes || !input.online;
  const rollLabel = rollbackLabel(input, area);
  const send = (args: { force?: boolean; clearFailed?: boolean }, msg: string) => void run.run({ machine, ...args }, msg);
  return (
    <div id={`machine-update-${machine}`} data-testid={`machine-update-${machine}`} className={focused ? "ring-2 ring-primary" : undefined}>
      {area.kind === "unsupported" ? (
        <p className={`${line} text-muted-foreground`}>{area.why}</p>
      ) : area.kind === "available" ? (
        <div className={line}>
          <span>Update available</span>
          <span className="font-mono text-xs text-muted-foreground">{`${area.from ? `v${area.from}` : "unknown"} → ${area.to ? `v${area.to}` : "newer"}`}</span>
          {area.legacy ? <span className="text-xs text-muted-foreground">older updater: updates each part separately</span> : null}
          <ConfirmButton
            label="Update"
            disabled={off || run.busy || !input.commands.includes("update.run")}
            onConfirm={() => send({}, `Update started on ${machine}.`)}
          />
        </div>
      ) : area.kind === "none" ? (
        <p className={`${line} text-muted-foreground`}>Up to date</p>
      ) : area.kind === "progress" ? (
        <p role="status" className={line}>
          {area.phase !== "healthy" ? <Loader2 data-spinner className="size-3 animate-spin" aria-hidden="true" /> : null}
          {area.label}
        </p>
      ) : area.kind === "waiting" ? (
        <div role="status" className={line}>
          <Loader2 data-spinner className="size-3 animate-spin" aria-hidden="true" />
          <span>{area.wolves > 0 ? `Waiting for ${area.wolves} wolf${area.wolves === 1 ? "" : "es"} to go idle` : "Waiting for wolves to go idle"}</span>
          <ConfirmButton label="Restart now" disabled={off || run.busy} onConfirm={() => send({ force: true }, `Restart now sent to ${machine}.`)} />
        </div>
      ) : area.kind === "failed" ? (
        <div className={line}>
          <Chip tone="bad">{area.rolledBack ? "Rolled back" : "Update failed"}</Chip>
          <span className="text-xs text-muted-foreground">{area.code}</span>
          <span className="text-xs text-destructive">{area.message}</span>
          {area.retryable ? (
            <ConfirmButton label="Retry" disabled={off || run.busy} onConfirm={() => send({ clearFailed: true }, `Retry sent to ${machine}.`)} />
          ) : null}
        </div>
      ) : null}
      {rollLabel ? (
        <div className={line}>
          <ConfirmButton
            label={rollLabel}
            confirmLabel={`Confirm ${rollLabel.toLowerCase()}`}
            disabled={off || rollback.busy}
            onConfirm={() => void rollback.run({ machine }, `Rollback started on ${machine}.`)}
          />
        </div>
      ) : null}
      <Notice inset notice={run.notice ?? rollback.notice} />
    </div>
  );
}

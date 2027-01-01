"use client";
// A machine card's update area: one whole-machine Update, the updater's live phase, waiting for idle wolves (Restart now), failure (Retry),
// Roll back, or why there is no updater. The model decides what shows (../model/machine-update.ts); this only draws it.
import { useMemo, type ReactNode } from "react";
import { useNoticed } from "../../../shared/query/hooks";
import { Button, Chip, ConfirmButton } from "../../../shared/ui/page";
import { Loader2 } from "lucide-react";
import { useRollbackMachine, useRunMachineUpdate, useUpdatesView } from "../hooks";
import { rollbackLabel, updateArea, type MachineUpdateInput, type WaitText } from "../model/machine-update";
import { useUpdateWaitDemo } from "../update-wait-demo";
import { answered, claimMachine, useSentLocks } from "../update-sent";
import { Notice } from "./notice";

const line = "flex min-h-[42px] flex-wrap items-center gap-2 border-t border-border px-3.5 py-2 text-sm";

const paragraphs = (text: readonly string[]): ReactNode => text.map((item, i) => <p key={i}>{item}</p>);

const waitBody = ({ head, wolves, notes }: WaitText): ReactNode => (
  <div className="flex min-w-0 flex-col gap-1.5">
    <div>{paragraphs(head)}</div>
    {wolves.length ? (
      <ul className="flex list-disc flex-col gap-0.5 pl-4">
        {wolves.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
    ) : null}
    <div className="text-xs text-muted-foreground">{paragraphs(notes)}</div>
  </div>
);

const RESTART_SENT = "Restart now sent to";
const waitText = "min-w-0 flex-1 basis-64 break-words";

export function MachineUpdateArea({
  machine,
  input: reported,
  writes,
  focused,
}: {
  machine: string;
  input: MachineUpdateInput;
  writes: boolean;
  focused: boolean;
}): ReactNode {
  const update = useRunMachineUpdate();
  // Every send but Restart now (force) holds the machine's lock, so its answer goes back to the lock.
  const run = useNoticed({
    ...update,
    run: async ({ claim, ...v }: Parameters<typeof update.run>[0] & { claim?: number }) => {
      const o = await update.run(v);
      if (claim !== undefined) answered(v.machine, claim, o.ok ? undefined : o.error.message);
      return o;
    },
  });
  const upd = useUpdatesView();
  const rows = useMemo(() => upd.data?.components ?? [], [upd.data]);
  const locked = useSentLocks(rows, upd.data !== undefined).has(machine);
  const rollback = useNoticed(useRollbackMachine());
  const demo = useUpdateWaitDemo();
  const input = demo ? { ...reported, ...demo } : reported;
  const area = updateArea(input);
  const off = !writes || !input.online;
  const rollLabel = rollbackLabel(input, area);
  const send = (args: { force?: boolean; clearFailed?: boolean }, msg: string) => {
    if (demo) return;
    const claim = args.force ? undefined : claimMachine(machine, rows);
    if (claim !== null) void run.run({ machine, ...args, claim }, msg);
  };
  const waits = area.kind === "waiting" || area.kind === "blocked";
  const updating = (
    <Button disabled busy>
      Updating…
    </Button>
  );
  const restartNow = <ConfirmButton label="Restart now" disabled={off || run.busy} onConfirm={() => send({ force: true }, `${RESTART_SENT} ${machine}.`)} />;
  return (
    <div id={`machine-update-${machine}`} data-testid={`machine-update-${machine}`} className={focused ? "ring-2 ring-primary" : undefined}>
      {area.kind === "unsupported" ? (
        <p className={`${line} text-muted-foreground`}>{area.why}</p>
      ) : area.kind === "available" ? (
        <div className={line}>
          <span>Update available</span>
          <span className="font-mono text-xs text-muted-foreground">{`${area.from ? `v${area.from}` : "unknown"} → ${area.to ? `v${area.to}` : "newer"}`}</span>
          {area.legacy ? <span className="text-xs text-muted-foreground">older updater: updates each part separately</span> : null}
          {locked ? (
            updating
          ) : (
            <ConfirmButton
              label="Update"
              disabled={off || !input.commands.includes("update.run")}
              onConfirm={() => send({}, `Update started on ${machine}.`)}
            />
          )}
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
          <div className={`${waitText} flex items-start gap-2`}>
            <Loader2 data-spinner className="mt-1 size-3 shrink-0 animate-spin" aria-hidden="true" />
            {waitBody(area)}
          </div>
          {restartNow}
        </div>
      ) : area.kind === "blocked" ? (
        <div role="status" className={line}>
          <div className={waitText}>{waitBody(area)}</div>
          {area.retries ? null : locked ? (
            updating
          ) : (
            <ConfirmButton label="Update" disabled={off} onConfirm={() => send({}, `Update started on ${machine}.`)} />
          )}
          {restartNow}
        </div>
      ) : area.kind === "failed" ? (
        <div className={line}>
          <Chip tone="bad">{area.rolledBack ? "Rolled back" : "Update failed"}</Chip>
          <span className="text-xs text-muted-foreground">{area.code}</span>
          <span className="text-xs text-destructive">{area.message}</span>
          {!area.retryable ? null : locked ? (
            updating
          ) : (
            <ConfirmButton label="Retry" disabled={off} onConfirm={() => send({ clearFailed: true }, `Retry sent to ${machine}.`)} />
          )}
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
      <Notice inset notice={(waits ? run.notice : run.notice?.text.startsWith(RESTART_SENT) ? null : run.notice) ?? rollback.notice} />
    </div>
  );
}

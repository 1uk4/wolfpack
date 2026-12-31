"use client";
// A machine card's update area: one whole-machine Update, the updater's live phase, waiting for idle wolves (Restart now), failure (Retry),
// Roll back, or why there is no updater. The model decides what shows (../model/machine-update.ts); this only draws it.
import { useMemo, type ReactNode } from "react";
import { useNoticed } from "../../../shared/query/hooks";
import { Button, Chip, ConfirmButton } from "../../../shared/ui/page";
import { Loader2 } from "lucide-react";
import { useRollbackMachine, useRunMachineUpdate, useUpdatesView } from "../hooks";
import { rollbackLabel, updateArea, type MachineUpdateInput } from "../model/machine-update";
import { answered, claimMachine, useSentLocks } from "../update-sent";
import { Notice } from "./notice";

const line = "flex min-h-[42px] flex-wrap items-center gap-2 border-t border-border px-3.5 py-2 text-sm";

function WaitingText({ one, many, on, more, tail }: { one: string; many: string; on: string[]; more?: number; tail: string }): ReactNode {
  if (on.length === 1 && !more) return `${one} ${on[0]}${on[0]!.endsWith("…") ? "" : "."} ${tail}`;
  return (
    <>
      <p>{many}</p>
      {on.map((item, i) => (
        <p key={i}>{item}</p>
      ))}
      {more ? <p>{`and ${more} more`}</p> : null}
      <p>{tail}</p>
    </>
  );
}

const waitText = "min-w-0 flex-1 basis-64 break-words";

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
  const area = updateArea(input);
  const off = !writes || !input.online;
  const rollLabel = rollbackLabel(input, area);
  const send = (args: { force?: boolean; clearFailed?: boolean }, msg: string) => {
    const claim = args.force ? undefined : claimMachine(machine, rows);
    if (claim !== null) void run.run({ machine, ...args, claim }, msg);
  };
  const updating = (
    <Button disabled busy>
      Updating…
    </Button>
  );
  const restartNow = (
    <ConfirmButton label="Restart now" disabled={off || run.busy} onConfirm={() => send({ force: true }, `Restart now sent to ${machine}.`)} />
  );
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
            <div className="min-w-0">
              {area.on ? (
                <WaitingText
                  one="Waiting for"
                  many="Waiting for:"
                  on={area.on}
                  more={area.more}
                  tail={`The update starts by itself when ${area.on.length > 1 ? "they finish" : "it finishes"}.`}
                />
              ) : area.wolves > 0 ? (
                `Waiting for ${area.wolves} wolf${area.wolves === 1 ? "" : "es"} to go idle`
              ) : (
                "Waiting for wolves to go idle"
              )}
            </div>
          </div>
          {restartNow}
        </div>
      ) : area.kind === "blocked" ? (
        <div role="status" className={line}>
          <div className={waitText}>
            {area.on ? (
              <WaitingText
                one="Not updated yet. Still busy:"
                many="Not updated yet. Still busy:"
                on={area.on}
                more={area.more}
                tail={area.retries ? "It retries by itself within 30 minutes." : `Press Update when ${area.on.length > 1 ? "they finish" : "it finishes"}.`}
              />
            ) : (
              `Not updated yet. Wolves stayed busy. ${area.retries ? "It retries by itself within 30 minutes." : "Press Update when they finish."}`
            )}
          </div>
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
      <Notice inset notice={run.notice ?? rollback.notice} />
    </div>
  );
}

"use client";
import type { ReactNode } from "react";
import type { SlotProps } from "../../../shared/manifest";
import { usePackLoadRead } from "../hooks";
import { updateArea, waitedOn } from "../model/machine-update";
import type { LoadMachine } from "../model/pack-load";
import { PackUpdateButton, PackUpdateLine, machineErrors, machineFailed, usePackUpdate, type PackUpdate } from "./pack-update";

const UPDATES_HREF = "#/settings?page=pack&sub=updates";

function heldUp(m: LoadMachine): string | null {
  if (!m.online) return null;
  const area = updateArea({ online: true, commands: ["update.run"], state: m.updateState, bundle: true, behind: [], busyWolves: 0 });
  if (area.kind !== "waiting" && area.kind !== "blocked") return null;
  const { names, more } = waitedOn(m.updateState);
  const on = names.length ? `${names.join(", ")}${more ? ` and ${more} more` : ""}` : "";
  if (area.kind === "waiting") return `${m.name}: update waiting for ${on || "wolves to go idle"}`;
  return `${m.name}: not updated yet${on ? `, still busy: ${on}` : ""}`;
}

function MachineNotes({ m, u }: { m: LoadMachine; u: PackUpdate }): ReactNode {
  const failed = machineFailed(u, m);
  const errors = machineErrors(u, m);
  const retryable = failed.filter((r) => r.machine !== null); // hub rows (hubd, console) have no machine to send a retry to
  const held = heldUp(m);
  return (
    <>
      {failed.length > 0 ? (
        <span data-testid="pack-machine-update-failed" className="flex items-center gap-1 px-3 text-destructive max-md:pr-0">
          {m.name}: update failed
          {retryable.length > 0 ? (
            <button
              type="button"
              aria-label={`Retry update on ${m.name}`}
              disabled={retryable.every((r) => u.locked.has(r.machine!))}
              onClick={() => retryable.forEach(u.retry)}
              className="min-h-11 px-2 underline md:min-h-6"
            >
              Retry
            </button>
          ) : null}
        </span>
      ) : null}
      {errors.map((e) => (
        <span key={e} data-testid="pack-machine-error" className="px-3 text-destructive max-md:order-1 max-md:w-full">
          {m.name}: {e}
        </span>
      ))}
      {held ? (
        <a
          href={UPDATES_HREF}
          title={held}
          className="flex min-h-11 items-center px-3 underline hover:text-foreground max-md:order-1 max-md:w-full max-md:min-w-0 md:min-h-6"
        >
          <span className="max-md:truncate">{held}</span>
        </a>
      ) : null}
    </>
  );
}

export function SidebarFooter({ online, total }: SlotProps["sidebar.footer"]): ReactNode {
  const q = usePackLoadRead();
  const u = usePackUpdate();
  const retry = (
    <button type="button" aria-label="Retry loading the pack" onClick={() => void q.refresh()} className="min-h-11 px-2 underline md:min-h-6">
      Retry
    </button>
  );
  return (
    // Below md the notes flow as a wrapping row, so the update line and the first failure share a line; waiting machines sort last.
    <div
      data-testid="sidebar-footer"
      className="flex max-h-vp-40 flex-col overflow-y-auto border-t border-border text-xs text-muted-foreground max-md:flex-row max-md:flex-wrap max-md:content-start max-md:items-center"
    >
      <div className="flex min-h-11 shrink-0 items-center gap-2 px-3 max-md:w-full md:min-h-7">
        <span className="grow">
          {online} of {total} online
        </span>
        <PackUpdateButton u={u} />
      </div>
      {q.data === undefined ? (
        q.error ? (
          <div role="alert" className="flex items-center gap-2 px-3 text-destructive max-md:w-full">
            <span className="grow">Could not load the pack.</span>
            {retry}
          </div>
        ) : (
          <p className="px-3 pb-2 max-md:w-full md:pb-1">Loading…</p>
        )
      ) : (
        <>
          {q.error ? (
            <div role="alert" className="flex items-center gap-2 px-3 max-md:w-full">
              <span className="grow">Couldn't refresh</span>
              {retry}
            </div>
          ) : null}
          {q.data.length === 0 ? <p className="px-3 pb-2 max-md:w-full md:pb-1">No machines reporting.</p> : null}
          <PackUpdateLine u={u} hosts={q.data} />
          {q.data.map((m) => (
            <MachineNotes key={m.id} m={m} u={u} />
          ))}
        </>
      )}
    </div>
  );
}

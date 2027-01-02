"use client";
import type { ReactNode } from "react";
import type { SlotProps } from "../../../shared/manifest";
import { usePackLoadRead } from "../hooks";
import { updateArea, updateFailed, waitedOn } from "../model/machine-update";
import type { LoadMachine } from "../model/pack-load";
import { PackUpdateButton, usePackUpdate, type PackUpdate } from "./pack-update";

const PACK_HREF = "#/settings?page=pack";

const isWaiting = (m: LoadMachine): boolean =>
  m.online && updateArea({ online: true, commands: ["update.run"], state: m.updateState, bundle: true, behind: [], busyWolves: 0 }).kind === "waiting";

const hostOf = (hosts: LoadMachine[], id: string) => hosts.find((m) => m.id === id || m.machine === id);
const onMachine = (m: LoadMachine, ids: ReadonlySet<string>) => ids.has(m.id) || (m.machine !== undefined && ids.has(m.machine));
const canRetry = (m: LoadMachine | undefined): boolean => m?.updateState?.error?.retryable ?? true;

function failures(u: PackUpdate, hosts: LoadMachine[]): { said: string; retryable: boolean }[] {
  const nameOf = (id: string) => hostOf(hosts, id)?.name ?? id;
  return [
    ...u.errors.filter(([id]) => hostOf(hosts, id)?.online !== false).map(([id, error]) => ({ said: `${nameOf(id)}: ${error}`, retryable: true })),
    ...u.rows
      .filter((r) => r.state === "failed" && r.online && !(r.machine !== null && u.locked.has(r.machine)))
      .map((r) => ({
        said: `Update failed on ${r.machine === null ? `the hub (${r.name})` : nameOf(r.machine)}`,
        retryable: r.machine === null || canRetry(hostOf(hosts, r.machine)),
      })),
    ...hosts
      .filter((m) => m.online && updateFailed(m.updateState) && !onMachine(m, u.locked))
      .map((m) => ({ said: `Update failed on ${m.name}`, retryable: canRetry(m) })),
  ];
}

function waitingFor(m: LoadMachine): string {
  const { names, more } = waitedOn(m.updateState);
  const on = names.length ? `${names.join(", ")}${more ? ` and ${more} more` : ""}` : "wolves to go idle";
  return `Waiting for ${on} on ${m.name}`;
}

function PackLink({ word, detail, className = "" }: { word: string; detail: string[]; className?: string }): ReactNode {
  const said = `${word === "Waiting" ? "" : `${word}: `}${detail.join("; ")}`;
  return (
    <a
      href={PACK_HREF}
      title={said}
      aria-label={said}
      className={`flex min-h-11 min-w-11 shrink-0 items-center justify-center px-2 font-medium hover:underline md:min-h-6 ${className}`}
    >
      {word}
    </a>
  );
}

export function SidebarFooter({ online, total }: SlotProps["sidebar.footer"]): ReactNode {
  const q = usePackLoadRead();
  const hosts = q.data ?? [];
  const stuck = hosts.filter((m) => updateFailed(m.updateState) && !canRetry(m));
  const u = usePackUpdate(new Set(stuck.flatMap((m) => [m.id, m.machine ?? m.id])));
  const failed = failures(u, hosts);
  const waiting = hosts.filter(isWaiting);
  const onlyWaits = [...u.busy].every((id) => waiting.some((m) => onMachine(m, new Set([id]))));
  const word = (): ReactNode => {
    if (failed.length > 0 && !((u.kind === "update" || u.kind === "updating") && failed.every((f) => !f.retryable)))
      return <PackLink word="Failed" detail={[...new Set(failed.map((f) => f.said))]} className="text-destructive" />;
    if (u.kind === "update") return <PackUpdateButton u={u} />;
    if (u.kind === "updating" && !onlyWaits) return <PackUpdateButton u={u} />;
    if (waiting.length > 0) return <PackLink word="Waiting" detail={waiting.map(waitingFor)} />;
    return u.kind ? <PackUpdateButton u={u} /> : null;
  };
  const shown = q.data ? word() : null;
  return (
    <div data-testid="sidebar-footer" className="flex min-h-11 items-center gap-2 border-t border-border px-3 text-xs text-muted-foreground md:min-h-7">
      <span className="min-w-0 grow truncate">
        {online} of {total} online
      </span>
      {shown ??
        (q.error ? (
          <span role="alert" className="flex shrink-0 items-center text-destructive">
            {q.data ? "Couldn't refresh" : "Could not load the pack."}
            <button type="button" aria-label="Retry loading the pack" onClick={() => void q.refresh()} className="min-h-11 min-w-11 px-2 underline md:min-h-6">
              Retry
            </button>
          </span>
        ) : q.data ? null : (
          <span className="shrink-0">Loading…</span>
        ))}
    </div>
  );
}

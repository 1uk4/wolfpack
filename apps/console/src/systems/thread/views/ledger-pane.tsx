"use client";
import { useState } from "react";
import type { ReactNode } from "react";
import type { LedgerEntry } from "@wolfpack/protocol";
import { SPEAKER, speakerBlock } from "../model/ledger";

function LedgerEntryRow({ e }: { e: LedgerEntry }): ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <li data-testid="ledger-entry" data-kind={e.kind} data-from={e.from} className={`flex flex-col gap-0.5 rounded-r py-1 pl-2 pr-1.5 ${speakerBlock(e.from)}`}>
      <div className="flex items-baseline gap-1.5 text-[11px]">
        <span data-testid="ledger-entry-sender" className={`font-medium ${(SPEAKER[e.from] ?? SPEAKER.system).text}`}>
          {(SPEAKER[e.from] ?? SPEAKER.system).label}
        </span>
        <span data-testid="ledger-entry-kind" className="font-mono text-muted-foreground">
          {e.kind}
        </span>
      </div>
      <button
        type="button"
        data-testid="ledger-entry-text"
        aria-expanded={open}
        className={`min-h-11 w-full cursor-pointer whitespace-pre-wrap break-words text-left ${open ? "" : "line-clamp-3"}`}
        onClick={() => setOpen((v) => !v)}
      >
        {e.text}
      </button>
    </li>
  );
}

/** The ledger column: its own scroll; stacks above the transcript below 900px (`shown` picks it there). `entries` null: this wolf has no ledger. */
export function LedgerPane({ entries, shown }: { entries: readonly LedgerEntry[] | null; shown: boolean }): ReactNode {
  return (
    <aside
      id="subagent-pane-ledger"
      role="tabpanel"
      aria-labelledby="subagent-tab-ledger"
      data-testid="subagent-ledger"
      aria-label="Ledger"
      className={`${shown ? "flex" : "hidden"} min-h-0 w-full flex-1 flex-col min-[900px]:flex min-[900px]:max-h-none min-[900px]:w-[340px] min-[900px]:flex-none min-[900px]:border-r`}
    >
      <div className="px-3 py-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">Ledger{entries ? ` (${entries.length})` : ""}</div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-2 text-xs" data-testid="subagent-ledger-scroll">
        {entries === null ? (
          <div className="text-muted-foreground" data-testid="subagent-ledger-missing">
            This wolf has no subagent ledger.
          </div>
        ) : entries.length === 0 ? (
          <div className="text-muted-foreground" data-testid="subagent-ledger-empty">
            No hand-offs yet.
          </div>
        ) : (
          <ol className="flex flex-col gap-2.5">
            {[...entries]
              .sort((a, b) => a.id - b.id)
              .map((e) => (
                <LedgerEntryRow key={e.id} e={e} />
              ))}
          </ol>
        )}
      </div>
    </aside>
  );
}

export type SubagentPane = "ledger" | "transcript";
const PANES: { id: SubagentPane; label: string }[] = [
  { id: "ledger", label: "Ledger" },
  { id: "transcript", label: "transcript" },
];

/** The Ledger | Transcript switch. Below 900px one pane shows at a time; from 900px both sit side by side, so it hides. */
export function PaneSwitch({ value, onChange }: { value: SubagentPane; onChange: (v: SubagentPane) => void }): ReactNode {
  return (
    <div
      role="tablist"
      aria-label="Subagent view"
      data-testid="subagent-switch"
      className="flex w-full gap-0.5 rounded-lg bg-muted p-0.5 min-[900px]:hidden max-md:order-last max-md:basis-full md:w-auto"
    >
      {PANES.map((p) => (
        <button
          key={p.id}
          type="button"
          role="tab"
          id={`subagent-tab-${p.id}`}
          aria-selected={value === p.id}
          aria-controls={`subagent-pane-${p.id}`}
          data-testid={`subagent-tab-${p.id}`}
          className={`min-h-11 flex-1 rounded-md px-3 text-xs font-medium ${value === p.id ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
          onClick={() => onChange(p.id)}
        >
          {p.label}
        </button>
      ))}
    </div>
  );
}

"use client";
// The sidebar's Pack panel (work-wolfpack-5wm3L66), above Settings: each machine with a load meter (the higher of CPU and RAM; amber
// from 70%, red from 90%) and, under it, its wolves with a bar for their share of the machine's RAM and their tokens over the last 24 h.
// Read-only (owner, 23 Dec): rows do nothing on click; the header folds the panel, kept per browser. Data loads only while it is open.
import { ChevronDown, ChevronRight } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { cn } from "../../../shared/ui/cn";
import { formatTokens } from "../../../shared/ui/format-tokens";
import { treeIndentClass } from "../../../shared/ui/layout";
import { usePackLoad } from "../hooks";
import { compactMb, type Heat, type LoadMachine, type LoadWolf } from "../model/pack-load";

const OPEN_KEY = "wolfpack:sidebar-pack-open";
const FILL: Record<Heat, string> = { ok: "bg-primary", warm: "bg-status-attention", hot: "bg-status-error" };
const INK: Record<Heat, string> = { ok: "text-muted-foreground", warm: "text-status-attention", hot: "text-status-error" };

function readOpen(): boolean {
  try {
    return window.localStorage.getItem(OPEN_KEY) !== "0";
  } catch {
    return true;
  }
}

function Bar({ pct, heat, label, thin }: { pct: number; heat: Heat; label: string; thin?: boolean }): ReactNode {
  return (
    <span
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(pct)}
      className={cn("block w-full overflow-hidden rounded-full bg-accent", thin ? "h-1" : "h-1.5")}
    >
      <span className={cn("block h-full rounded-full", FILL[heat])} style={{ width: `${Math.max(2, Math.min(100, pct))}%` }} />
    </span>
  );
}

function MachineRow({ m }: { m: LoadMachine }): ReactNode {
  const pct = (n: number | undefined) => `${Math.round(n ?? 0)}%`;
  return (
    <div data-testid="pack-machine" data-heat={m.heat} className={cn("px-3 py-1", !m.online && "opacity-50")}>
      <div className="flex items-center gap-2 text-sm">
        <span className="min-w-0 grow truncate">{m.name}</span>
        {!m.online ? (
          <span className="shrink-0 text-xs text-muted-foreground">offline</span>
        ) : m.loadPct !== undefined ? (
          <span className={cn("shrink-0 text-xs tabular-nums", INK[m.heat])}>
            CPU {pct(m.cpuPct)} · RAM {pct(m.memPct)}
            {m.diskHeat !== "ok" ? <span className={INK[m.diskHeat]}> · Disk {pct(m.diskPct)}</span> : null}
          </span>
        ) : null}
      </div>
      {m.loadPct !== undefined ? <Bar pct={m.loadPct} heat={m.heat} label={`${m.name} load`} /> : null}
    </div>
  );
}

function WolfRow({ w }: { w: LoadWolf }): ReactNode {
  const tokens = w.tokens !== undefined ? `${formatTokens(w.tokens)} tok 24h` : null;
  const usd = w.usd !== undefined ? ` ($${w.usd.toFixed(2)})` : "";
  return (
    <div data-testid="pack-wolf" className={cn("py-0.5 pl-3 pr-3", treeIndentClass(1), !w.online && "opacity-50")}>
      <div className="flex items-center gap-2 text-xs">
        <span className="min-w-0 grow truncate text-foreground">{w.name}</span>
        <span className="shrink-0 tabular-nums text-muted-foreground" title={tokens ? `${w.tokens} tokens in the last 24 h${usd}` : undefined}>
          {w.online ? [w.rssMb !== undefined ? compactMb(w.rssMb) : null, tokens].filter(Boolean).join(" · ") || "online" : "offline"}
        </span>
      </div>
      {w.memShare !== undefined ? <Bar pct={w.memShare} heat="ok" thin label={`${w.name} memory, share of the machine`} /> : null}
    </div>
  );
}

function PackBody(): ReactNode {
  const q = usePackLoad();
  if (q.data === undefined && q.error) {
    return (
      <div role="alert" className="flex items-center gap-2 px-3 py-1 text-xs text-destructive">
        <span className="grow">Could not load the pack.</span>
        <button type="button" onClick={() => void q.refresh()} className="hit-area min-h-6 rounded-md px-2 underline hover:bg-accent">
          Retry
        </button>
      </div>
    );
  }
  if (q.data === undefined) return <p className="px-3 py-1 text-xs text-muted-foreground">Loading…</p>;
  if (q.data.length === 0) return <p className="px-3 py-1 text-xs text-muted-foreground">No machines reporting.</p>;
  return (
    <div data-testid="pack-panel-body" className="flex max-h-vp-40 flex-col gap-1 overflow-y-auto pb-1">
      {q.data.map((m) => (
        <div key={m.id}>
          <MachineRow m={m} />
          {m.wolves.map((w) => (
            <WolfRow key={w.name} w={w} />
          ))}
        </div>
      ))}
    </div>
  );
}

export function PackPanel(): ReactNode {
  const [open, setOpen] = useState(true);
  useEffect(() => setOpen(readOpen()), []);
  const toggle = () => {
    const next = !open;
    setOpen(next);
    try {
      window.localStorage.setItem(OPEN_KEY, next ? "1" : "0");
    } catch {
      /* private mode: the fold lasts this page only */
    }
  };
  return (
    <section aria-label="Pack" data-testid="pack-panel" className="mb-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={toggle}
        className="flex min-h-11 w-full items-center gap-1.5 rounded-md px-2 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        {open ? <ChevronDown className="size-3" aria-hidden="true" /> : <ChevronRight className="size-3" aria-hidden="true" />}
        Pack
      </button>
      {open ? <PackBody /> : null}
    </section>
  );
}

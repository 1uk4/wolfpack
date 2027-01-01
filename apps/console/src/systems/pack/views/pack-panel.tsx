"use client";
// The sidebar's Pack panel (work-wolfpack-5wm3L66), above Settings: each machine with CPU and RAM rings (amber from 70%, red from 90%) and, under it, its wolves with a bar for their share of the machine's RAM and their tokens over the last 24 h.
// Read-only (owner, 23 Dec): rows do nothing on click; the header folds the panel, kept per browser. The 30 s presence poll runs while folded (the live count); the 1 s load watch lease is held only while it is open.
import { ChevronDown, ChevronRight } from "lucide-react";
import { useId, useSyncExternalStore, type ReactNode } from "react";
import { PackUpdateButton, PackUpdateLine, machineErrors, machineFailed, usePackUpdate, type PackUpdate } from "./pack-update";
import { cn } from "../../../shared/ui/cn";
import { formatTokens } from "../../../shared/ui/format-tokens";
import { treeIndentClass } from "../../../shared/ui/layout";
import { usePackHistory, usePackLoad, usePackWatch } from "../hooks";
import { MeterRing } from "./meter-ring";
import { heatOf } from "../../../shared/pack/load-heat";
import { newerPoint, type LoadPoint } from "../../../shared/pack/load-history";
import { compactMb, maxTokens, type LoadMachine, type LoadWolf } from "../model/pack-load";

const OPEN_KEY = "wolfpack:sidebar-pack-open";

const openSubs = new Set<() => void>();
function subscribeOpen(f: () => void): () => void {
  openSubs.add(f);
  window.addEventListener("storage", f);
  return () => {
    openSubs.delete(f);
    window.removeEventListener("storage", f);
  };
}
// Private mode: storage refuses writes, so the fold lives in memory for this page.
let memoryOpen: boolean | null = null;
function readOpen(): boolean {
  if (memoryOpen !== null) return memoryOpen;
  try {
    return window.localStorage.getItem(OPEN_KEY) === "1";
  } catch {
    return false;
  }
}
const serverOpen = () => false;

/** A teal share bar (memory, tokens): informational, never an alert colour. */
function Bar({ pct, label }: { pct: number; label: string }): ReactNode {
  return (
    <span
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(pct)}
      className="block h-[3px] min-w-0 w-full overflow-hidden rounded-full bg-accent"
    >
      <span className="block h-full rounded-full bg-primary" style={{ width: `${Math.max(2, Math.min(100, pct))}%` }} />
    </span>
  );
}

const SPARK = {
  ok: "var(--primary)",
  warm: "var(--status-attention)",
  hot: "var(--status-error)",
} as const;

/** The machine's CPU over the last 3 min: a thin line with a faint fill, in its heat colour. Decorative; nothing under 2 points. */
function Spark({ points, heat }: { points: LoadPoint[] | undefined; heat: LoadMachine["heat"] }): ReactNode {
  if (!points || points.length < 2) return null;
  const x = (i: number) => ((i / (points.length - 1)) * 100).toFixed(1);
  const y = (p: number) => (16 - (Math.min(100, Math.max(0, p)) / 100) * 14).toFixed(1);
  const line = points.map((p, i) => `${i ? "L" : "M"}${x(i)} ${y(p.cpuPct)}`).join("");
  return (
    <span title="Machine CPU over the last 3 minutes" className="block">
      <svg aria-hidden="true" data-testid="pack-spark" viewBox="0 0 100 18" preserveAspectRatio="none" className="mt-1 block h-4 w-full">
        <path d={`${line}L100 18L0 18Z`} fill={SPARK[heat]} fillOpacity={0.12} />
        <path d={line} fill="none" stroke={SPARK[heat]} strokeWidth={1.2} vectorEffect="non-scaling-stroke" />
      </svg>
    </span>
  );
}

function MachineRow({ m, history, u }: { m: LoadMachine; history?: LoadPoint[]; u: PackUpdate }): ReactNode {
  const failed = machineFailed(u, m);
  const errors = machineErrors(u, m);
  // No poll time (sample data) means nothing to compare with: keep the row's own values.
  const fresh = m.at === undefined ? undefined : newerPoint(history, m.at);
  const cpu = fresh?.cpuPct ?? m.cpuPct;
  const mem = fresh?.memPct ?? m.memPct;
  const retryable = failed.filter((r) => r.machine !== null); // hub rows (hubd, console) have no machine to send a retry to
  return (
    <div data-testid="pack-machine" data-heat={m.heat} className={cn("px-3 py-1", !m.online && "opacity-50")}>
      <div className="flex min-h-9 items-center gap-2">
        <span className="flex min-w-0 grow flex-col">
          <span className="truncate text-sm">{m.name}</span>
          {failed.length > 0 ? (
            <span data-testid="pack-machine-update-failed" className="flex items-center gap-1 text-xs text-destructive">
              update failed
              {retryable.length > 0 ? (
                <>
                  {" ·"}
                  <button
                    type="button"
                    disabled={retryable.every((r) => u.locked.has(r.machine!))}
                    onClick={() => retryable.forEach(u.retry)}
                    className="hit-area min-h-11 underline"
                  >
                    Retry
                  </button>
                </>
              ) : null}
            </span>
          ) : null}
          {errors.map((e) => (
            <span key={e} data-testid="pack-machine-error" className="truncate text-xs text-destructive">
              {e}
            </span>
          ))}
        </span>
        {!m.online ? (
          <span className="shrink-0 text-xs text-muted-foreground">offline</span>
        ) : m.loadPct !== undefined ? (
          <span className="flex shrink-0 items-center gap-1.5">
            <MeterRing
              pct={cpu ?? 0}
              heat={heatOf(cpu)}
              label={`${m.name} CPU ${Math.round(cpu ?? 0)}%`}
              title={`CPU: ${Math.round(cpu ?? 0)}% of the processor in use right now`}
            />
            <MeterRing
              pct={mem ?? 0}
              heat={heatOf(mem)}
              label={`${m.name} RAM ${Math.round(mem ?? 0)}%`}
              title={`Memory: ${Math.round(mem ?? 0)}% of this machine's RAM in use`}
            />
            {m.diskHeat !== "ok" ? (
              <MeterRing
                pct={m.diskPct ?? 0}
                heat={m.diskHeat}
                label={`${m.name} disk ${Math.round(m.diskPct ?? 0)}%`}
                title={`Disk: ${Math.round(m.diskPct ?? 0)}% full${m.diskHeat === "hot" ? " (nearly full, free space soon)" : " (getting full)"}`}
              />
            ) : null}
          </span>
        ) : null}
      </div>
      {m.online ? <Spark points={history} heat={m.heat} /> : null}
    </div>
  );
}

function WolfRow({ w, maxTok }: { w: LoadWolf; maxTok: number }): ReactNode {
  const usd = w.usd !== undefined ? ` ($${w.usd.toFixed(2)})` : "";
  const exact = w.tokens !== undefined ? `${w.name}: ${w.tokens.toLocaleString("en-US")} tokens in the last 24 h${usd}` : "";
  const label = !w.online
    ? "offline"
    : [w.rssMb !== undefined ? compactMb(w.rssMb) : "", w.tokens !== undefined ? formatTokens(w.tokens) : ""].filter(Boolean).join(" · ");
  const memTitle = `${w.name} memory: ${w.rssMb !== undefined ? compactMb(w.rssMb) : "unknown"}, ${Math.round(w.memShare ?? 0)}% of this machine`;
  return (
    <div data-testid="pack-wolf" className={cn("flex min-h-7 items-center gap-2 py-0.5 pl-3 pr-3 text-xs", treeIndentClass(1), !w.online && "opacity-50")}>
      <span className="w-14 shrink-0 truncate text-foreground" title={w.name}>
        {w.name}
      </span>
      <span className="flex min-w-0 grow flex-col gap-0.5">
        {w.online && w.memShare !== undefined ? (
          <span title={memTitle} className="block">
            <Bar pct={w.memShare} label={`${w.name} memory, share of the machine`} />
          </span>
        ) : null}
        {w.online && w.tokens !== undefined ? (
          <span title={`${exact}, bar relative to the busiest wolf`} className="block">
            <Bar pct={maxTok > 0 ? (w.tokens / maxTok) * 100 : 0} label={exact} />
          </span>
        ) : null}
      </span>
      <span title="Memory in use · tokens used in the last 24 h" className="shrink-0 whitespace-nowrap text-right tabular-nums text-muted-foreground">
        {label}
      </span>
    </div>
  );
}

function PackBody({ fill, u, q, id }: { fill: boolean; u: PackUpdate; q: PackQuery; id: string }): ReactNode {
  usePackWatch();
  const history = usePackHistory(q.data);
  if (q.data === undefined && q.error) {
    return (
      <div role="alert" className="flex items-center gap-2 px-3 py-1 text-xs text-destructive">
        <span className="grow">Could not load the pack.</span>
        <button type="button" onClick={() => void q.refresh()} className="hit-area min-h-11 rounded-md px-2 underline hover:bg-accent">
          Retry
        </button>
      </div>
    );
  }
  if (q.data === undefined) return <p className="px-3 py-1 text-xs text-muted-foreground">Loading…</p>;
  if (q.data.length === 0) return <p className="px-3 py-1 text-xs text-muted-foreground">No machines reporting.</p>;
  const maxTok = maxTokens(q.data);
  return (
    <div
      id={id}
      data-testid="pack-panel-body"
      className={cn("flex flex-col gap-1 overflow-y-auto overflow-x-hidden pb-1", fill ? "min-h-0 grow" : "max-h-vp-40")}
    >
      {q.error ? (
        <div role="alert" className="flex items-center gap-2 px-3 text-xs text-muted-foreground">
          <span className="grow">Couldn't refresh</span>
          <button type="button" onClick={() => void q.refresh()} className="hit-area min-h-11 rounded-md px-2 underline hover:bg-accent">
            Retry
          </button>
        </div>
      ) : null}
      <PackUpdateLine u={u} hosts={q.data} />
      {q.data.map((m) => (
        <div key={m.id}>
          <MachineRow m={m} history={history[m.id]} u={u} />
          {m.wolves.map((w) => (
            <WolfRow key={w.name} w={w} maxTok={maxTok} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** The Pack fold state, remembered per browser. Closed until the owner opens it; closed on the server. */
export function usePackOpen(): [boolean, () => void] {
  const open = useSyncExternalStore(subscribeOpen, readOpen, serverOpen);
  const toggle = () => {
    try {
      window.localStorage.setItem(OPEN_KEY, open ? "0" : "1");
      memoryOpen = null;
    } catch {
      memoryOpen = !open; // private mode: the fold lasts this page only
    }
    openSubs.forEach((f) => f());
  };
  return [open, toggle];
}

type PackQuery = ReturnType<typeof usePackLoad>;

/** Machines connected to the hub right now, from the same presence read as the rows. */
function LiveCount({ machines }: { machines: LoadMachine[] | undefined }): ReactNode {
  const n = (machines ?? []).filter((m) => m.online).length;
  return (
    <span data-testid="pack-live" className="mr-1 flex items-center gap-1 normal-case tracking-normal">
      <span aria-hidden="true" className={cn("size-1.5 rounded-full", n > 0 ? "bg-teal-400 motion-safe:animate-pulse" : "bg-muted-foreground/40")} />
      {n} live
    </span>
  );
}

/** `state` lets the sidebar own the fold; `fill` makes the open body take the height its parent gives instead of a capped box. */
export function PackPanel({ state, fill = false }: { state?: [boolean, () => void]; fill?: boolean }): ReactNode {
  const own = usePackOpen();
  const [open, toggle] = state ?? own;
  const u = usePackUpdate();
  const q = usePackLoad(); // the one load read (and poll) for the live count and the body
  const bodyId = useId();
  const grow = fill && open;
  return (
    <section aria-label="Pack" data-testid="pack-panel" className={cn("mb-1", grow && "flex min-h-0 grow flex-col")}>
      <div className="flex items-center">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? bodyId : undefined}
          onClick={toggle}
          className="flex min-h-11 min-w-0 grow items-center gap-1.5 rounded-md px-2 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          {open ? <ChevronDown className="size-3" aria-hidden="true" /> : <ChevronRight className="size-3" aria-hidden="true" />}
          <span className="grow text-left">Pack</span>
          <LiveCount machines={q.data} />
          <span
            title="Per wolf: memory in use · tokens used in the last 24 hours. Rings per machine: CPU, memory, and disk when it's getting full."
            className="normal-case tracking-normal"
          >
            24h
          </span>
        </button>
        <PackUpdateButton u={u} />
      </div>
      {open ? <PackBody fill={grow} u={u} q={q} id={bodyId} /> : null}
    </section>
  );
}

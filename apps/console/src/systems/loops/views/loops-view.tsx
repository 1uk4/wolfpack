"use client";
// The Loops page: header (live status, domain tabs, filters), then the loops table with expandable run history.
// Room is left above the table for a Now strip and a Today timeline, and beside it for a detail panel.
import { Plus } from "lucide-react";
import { memo, useCallback, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { useOpenThread } from "../../../shared/chat-bar/bar-open";
import { StatusDot, type StatusTone } from "../../../shared/ui/badge";
import { Button } from "../../../shared/ui/button";
import { StateBlock } from "../../../shared/ui/page";
import { Switch } from "../../../shared/ui/controls";
import { cn } from "../../../shared/ui/cn";
import { Tabs } from "../../../shared/ui/tabs";
import { useLoopDomains, useLoopRuns, useLoops } from "../hooks";
import {
  countdown,
  cronWords,
  filterLoops,
  formatWhen,
  historyRuns,
  runDuration,
  runsText,
  statusLine,
  type LoopItem,
  type Run,
  type RunStatus,
} from "../model";

const TONE: Record<RunStatus, StatusTone> = {
  ok: "online",
  running: "online", // drawn as the primary accent in RunDot
  waiting: "attention",
  failed: "error",
  skipped: "offline",
};
const field = "min-h-11 @2xl:min-h-9 rounded-md border border-border bg-background px-2 text-sm text-foreground";

/** Status dot of a run: running is a pulsing accent dot, waiting a gently breathing warning dot, the rest are still (keyframes in tokens.css). */
function RunDot({ status }: { status: RunStatus }): ReactNode {
  return (
    <span data-loop-dot={status} className="inline-flex">
      <StatusDot tone={TONE[status]} label={status} className={status === "running" ? "bg-primary" : undefined} />
    </span>
  );
}

// One shared 1s clock: only the leaf components below subscribe, so a tick never re-renders the table.
const clockListeners = new Set<() => void>();
let clockTimer: ReturnType<typeof setInterval> | undefined;
let clockNow = Date.now();
function subscribeClock(cb: () => void): () => void {
  clockListeners.add(cb);
  clockNow = Date.now();
  clockTimer ??= setInterval(() => {
    clockNow = Date.now();
    clockListeners.forEach((l) => l());
  }, 1000);
  return () => {
    clockListeners.delete(cb);
    if (clockListeners.size === 0) {
      clearInterval(clockTimer);
      clockTimer = undefined;
    }
  };
}
const useNow = (): number =>
  useSyncExternalStore(
    subscribeClock,
    () => clockNow,
    () => clockNow,
  );

function Countdown({ at }: { at: string }): ReactNode {
  return <>{countdown(Date.parse(at), useNow())}</>;
}
function When({ iso, tz }: { iso: string; tz?: string }): ReactNode {
  return <>{formatWhen(iso, useNow(), tz)}</>;
}
function Elapsed({ run }: { run: Run }): ReactNode {
  return <>{runDuration(run, useNow())}</>;
}
function StatusPill({ loops }: { loops: readonly LoopItem[] }): ReactNode {
  const text = statusLine(loops, useNow());
  return (
    <span
      role="status"
      title={text}
      className="min-w-0 shrink truncate rounded-full border border-border px-3 py-0.5 text-xs text-muted-foreground tabular-nums"
    >
      {text}
    </span>
  );
}

function RunLine({ run, tz }: { run: Run; tz?: string }): ReactNode {
  const open = useOpenThread();
  return (
    <li className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 border-b border-border/40 py-2 text-xs @2xl:grid-cols-[9rem_6rem_5rem_1fr_auto]">
      <span className="text-muted-foreground">{run.startedAt ? <When iso={run.startedAt} tz={tz} /> : "—"}</span>
      <span className="flex items-center gap-1.5">
        <RunDot status={run.status} />
        {run.status}
      </span>
      <span className="text-muted-foreground">
        <Elapsed run={run} />
      </span>
      <span className="col-span-2 min-w-0 truncate @2xl:col-span-1">{run.summary ?? ""}</span>
      {run.threadId ? (
        <Button variant="ghost" size="sm" className="min-h-(--hit) @2xl:min-h-0" onClick={() => open(run.threadId!)}>
          Open thread
        </Button>
      ) : (
        <span />
      )}
    </li>
  );
}

function History({ id, current, tz }: { id: string; current?: Run; tz?: string }): ReactNode {
  const q = useLoopRuns(id);
  if (q.error) return <StateBlock kind="error" text="Could not load runs" onRetry={() => void q.refresh()} />;
  if (!q.data) return <StateBlock kind="loading" text="Loading runs" inline />;
  if (q.data.length === 0) return <StateBlock kind="empty" text="No runs yet" />;
  const runs = historyRuns(current, q.data);
  return (
    <ul aria-label="Recent runs" className="px-4 @2xl:pl-14">
      {runs.map((r) => (
        <RunLine key={r.runId} run={r} tz={tz} />
      ))}
    </ul>
  );
}

const LoopRow = memo(function LoopRow({ loop, onToggle, tz }: { loop: LoopItem; onToggle: (id: string, enabled: boolean) => void; tz?: string }): ReactNode {
  const [open, setOpen] = useState(false);
  const enabled = loop.loop.enabled;
  const last = loop.loop.lastRun; // the last finished run; the current one shows in the history
  const historyId = `loop-history-${loop.id}`;
  return (
    <li className="border-b border-border/60" data-testid="loop-row">
      <div className="grid grid-cols-[auto_1fr_auto] items-center gap-x-3 px-4 py-2 @2xl:grid-cols-[3rem_minmax(0,2fr)_5rem_9rem_8rem_minmax(0,3fr)_9rem]">
        <Switch checked={enabled} onCheckedChange={(v) => onToggle(loop.id, v)} aria-label={`${loop.title} enabled`} />
        <button
          type="button"
          aria-expanded={open}
          aria-controls={historyId}
          onClick={() => setOpen((o) => !o)}
          className={cn("min-h-11 min-w-0 truncate text-left text-sm font-medium transition-opacity duration-(--motion-base)", !enabled && "opacity-50")}
        >
          {loop.title}
          {enabled ? "" : <span className="font-normal text-muted-foreground"> · paused</span>}
        </button>
        <span className="col-start-3 text-xs text-muted-foreground tabular-nums @2xl:hidden">{enabled ? <Countdown at={loop.scheduledFor} /> : ""}</span>
        <div
          className={cn(
            "col-span-3 grid grid-cols-subgrid gap-y-0.5 text-xs transition-opacity duration-(--motion-base) @2xl:contents",
            !enabled && "opacity-50",
          )}
        >
          <span className="col-span-3 text-muted-foreground @2xl:col-span-1">
            {loop.assignee}
            <span className="@2xl:hidden"> · {cronWords(loop.loop.repeat)}</span>
          </span>
          <span className="hidden @2xl:block">{cronWords(loop.loop.repeat)}</span>
          <span className="hidden tabular-nums @2xl:block">{enabled ? <Countdown at={loop.scheduledFor} /> : "—"}</span>
          <span className="col-span-3 flex min-w-0 items-center gap-1.5 @2xl:col-span-1">
            {last ? (
              <>
                <RunDot status={last.status} />
                <span className="truncate">{last.summary ?? last.status}</span>
              </>
            ) : (
              "—"
            )}
          </span>
          <span className="col-span-3 text-muted-foreground @2xl:col-span-1">{runsText(loop.runs7d)}</span>
        </div>
      </div>
      {open ? (
        <div id={historyId} className="bg-muted/20">
          <History id={loop.id} current={loop.current} tz={tz} />
        </div>
      ) : null}
    </li>
  );
});

export function LoopsView({ tz, onNewLoop }: { tz?: string; onNewLoop?: () => void } = {}): ReactNode {
  const loops = useLoops();
  const domains = useLoopDomains();
  const [domain, setDomain] = useState("all");
  const [enabledOnly, setEnabledOnly] = useState(false);
  const [search, setSearch] = useState("");
  // Enabled overrides, applied before the status line, the filter and the rows so all three agree. Local only until the engine write is wired: this is the single swap point.
  const [overrides, setOverrides] = useState<ReadonlyMap<string, boolean>>(new Map());
  const onToggle = useCallback((id: string, enabled: boolean) => setOverrides((m) => new Map(m).set(id, enabled)), []);
  const fetched = loops.data;
  const all = useMemo(
    () => fetched?.map((l) => (overrides.has(l.id) ? { ...l, loop: { ...l.loop, enabled: overrides.get(l.id)! } } : l)),
    [fetched, overrides],
  );
  const rows = useMemo(
    () =>
      all
        ? filterLoops(all, {
            domain: domain === "all" ? null : domain,
            enabledOnly,
            search,
          })
        : [],
    [all, domain, enabledOnly, search],
  );
  const tabs = [{ id: "all", label: "All" }, ...(domains.data ?? []).map((d) => ({ id: d, label: d }))];

  return (
    <div className="@container flex min-w-0 flex-col">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 @2xl:flex-nowrap">
        {all ? <StatusPill loops={all} /> : null}
        <Tabs label="Domain" items={tabs} value={domain} onChange={setDomain} />
        <label htmlFor="loops-enabled-only" className="flex shrink-0 items-center gap-1 text-sm">
          <Switch id="loops-enabled-only" checked={enabledOnly} onCheckedChange={setEnabledOnly} />
          Enabled only
        </label>
        <input
          type="search"
          aria-label="Search loops"
          placeholder="Search loops…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className={cn(field, "w-full @2xl:w-auto @2xl:min-w-40 @2xl:max-w-56 @2xl:flex-1")}
        />
        <span className="hidden flex-1 @2xl:block" />
        <Button className="shrink-0" onClick={() => onNewLoop?.()}>
          <Plus className="size-4" aria-hidden /> New loop
        </Button>
      </div>
      {loops.error ? (
        <StateBlock kind="error" text="Could not load loops" onRetry={() => void loops.refresh()} />
      ) : !all ? (
        <StateBlock kind="loading" text="Loading loops" />
      ) : rows.length === 0 ? (
        <StateBlock kind="empty" text={all.length === 0 ? "No loops yet" : "No loops match"} />
      ) : (
        <>
          <div className="hidden grid-cols-[3rem_minmax(0,2fr)_5rem_9rem_8rem_minmax(0,3fr)_9rem] gap-x-3 border-b border-border px-4 py-1.5 text-xs text-muted-foreground uppercase @2xl:grid">
            <span>On</span>
            <span>Loop</span>
            <span>Wolf</span>
            <span>Schedule</span>
            <span>Next run</span>
            <span>Last run</span>
            <span>Runs</span>
          </div>
          <ul aria-label="Loops">
            {rows.map((l) => (
              <LoopRow key={l.id} loop={l} onToggle={onToggle} tz={tz} />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

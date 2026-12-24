"use client";
// The Loops page: header (live status, domain tabs, filters), then the loops table with expandable run history.
// Room is left above the table for a Now strip and a Today timeline, and beside it for a detail panel.
import { Plus } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useOpenThread } from "../../../shared/chat-bar/bar-open";
import { StatusDot, type StatusTone } from "../../../shared/ui/badge";
import { Button } from "../../../shared/ui/button";
import { StateBlock } from "../../../shared/ui/page";
import { Switch } from "../../../shared/ui/controls";
import { cn } from "../../../shared/ui/cn";
import { motionEnabled } from "../../../shared/ui/motion-flag";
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

const DOT_CSS =
  "@keyframes wp-loop-pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.35;transform:scale(1.5)}}" +
  "@keyframes wp-loop-breathe{0%,100%{opacity:1}50%{opacity:.4}}" +
  "[data-loop-dot=running]{animation:wp-loop-pulse var(--motion-loader) ease-in-out infinite}" +
  "[data-loop-dot=waiting]{animation:wp-loop-breathe var(--motion-loader) ease-in-out infinite}" +
  "@media (prefers-reduced-motion:reduce){html:not([data-motion=on]) [data-loop-dot]{animation:none}}" +
  "html[data-motion=off] [data-loop-dot]{animation:none}";

/** Status dot of a run: running is a pulsing accent dot, waiting a gently breathing warning dot, the rest are still. */
function RunDot({ status }: { status: RunStatus }): ReactNode {
  return (
    <>
      <style>{DOT_CSS}</style>
      <span data-loop-dot={status} className="inline-flex">
        <StatusDot tone={TONE[status]} label={status} className={status === "running" ? "bg-primary" : undefined} />
      </span>
    </>
  );
}

/** Re-renders every second so countdowns stay live. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}

function RunLine({ run, now, tz }: { run: Run; now: number; tz?: string }): ReactNode {
  const open = useOpenThread();
  return (
    <li className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 border-b border-border/40 py-2 text-xs @2xl:grid-cols-[9rem_6rem_5rem_1fr_auto]">
      <span className="text-muted-foreground">{run.startedAt ? formatWhen(run.startedAt, now, tz) : "—"}</span>
      <span className="flex items-center gap-1.5">
        <RunDot status={run.status} />
        {run.status}
      </span>
      <span className="text-muted-foreground">
        {run.status === "running" && run.startedAt ? `${Math.max(0, Math.round((now - Date.parse(run.startedAt)) / 60000))}m so far` : runDuration(run)}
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

function History({ id, current, now, tz }: { id: string; current?: Run; now: number; tz?: string }): ReactNode {
  const q = useLoopRuns(id);
  if (q.error) return <StateBlock kind="error" text="Could not load runs" onRetry={() => void q.refresh()} />;
  if (!q.data) return <StateBlock kind="loading" text="Loading runs" inline />;
  if (q.data.length === 0) return <StateBlock kind="empty" text="No runs yet" />;
  const runs = historyRuns(current, q.data);
  return (
    <ul aria-label="Recent runs" className="px-4 @2xl:pl-14">
      {runs.map((r) => (
        <RunLine key={r.runId} run={r} now={now} tz={tz} />
      ))}
    </ul>
  );
}

function LoopRow({ loop, now, tz }: { loop: LoopItem; now: number; tz?: string }): ReactNode {
  const [open, setOpen] = useState(false);
  const [enabled, setEnabled] = useState(loop.loop.enabled); // local only until the engine API is wired
  const last = loop.loop.lastRun;
  const shown = last; // the last finished run; the current one shows in the history
  return (
    <li className="border-b border-border/60" data-testid="loop-row">
      <div className="grid grid-cols-[auto_1fr_auto] items-center gap-x-3 px-4 py-2 @2xl:grid-cols-[3rem_minmax(0,2fr)_5rem_9rem_8rem_minmax(0,3fr)_9rem]">
        <Switch checked={enabled} onCheckedChange={setEnabled} aria-label={`${loop.title} enabled`} />
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className={cn("min-h-11 min-w-0 truncate text-left text-sm font-medium transition-opacity duration-(--motion-base)", !enabled && "opacity-50")}
        >
          {loop.title}
          {enabled ? "" : <span className="font-normal text-muted-foreground"> · paused</span>}
        </button>
        <span className="col-start-3 text-xs text-muted-foreground tabular-nums @2xl:hidden">
          {enabled ? countdown(Date.parse(loop.scheduledFor), now) : ""}
        </span>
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
          <span className="hidden tabular-nums @2xl:block">{enabled ? countdown(Date.parse(loop.scheduledFor), now) : "—"}</span>
          <span className="col-span-3 flex min-w-0 items-center gap-1.5 @2xl:col-span-1">
            {shown ? (
              <>
                <RunDot status={shown.status} />
                <span className="truncate">{shown.summary ?? shown.status}</span>
              </>
            ) : (
              "—"
            )}
          </span>
          <span className="col-span-3 text-muted-foreground @2xl:col-span-1">{runsText(loop.runs7d)}</span>
        </div>
      </div>
      <div
        className="grid transition-[grid-template-rows] duration-(--motion-base) ease-(--ease-out)"
        style={{
          gridTemplateRows: open ? "1fr" : "0fr",
          transitionDuration: motionEnabled() ? undefined : "0ms",
        }}
      >
        <div className="min-h-0 overflow-hidden bg-muted/20">{open ? <History id={loop.id} current={loop.current} now={now} tz={tz} /> : null}</div>
      </div>
    </li>
  );
}

export function LoopsView({ tz, onNewLoop }: { tz?: string; onNewLoop?: () => void } = {}): ReactNode {
  const now = useNow();
  const loops = useLoops();
  const domains = useLoopDomains();
  const [domain, setDomain] = useState("all");
  const [enabledOnly, setEnabledOnly] = useState(false);
  const [search, setSearch] = useState("");
  const all = loops.data;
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
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
        {all ? (
          <span role="status" className="rounded-full border border-border px-3 py-0.5 text-xs text-muted-foreground tabular-nums">
            {statusLine(all, now)}
          </span>
        ) : null}
        <Tabs label="Domain" items={tabs} value={domain} onChange={setDomain} />
        <div className="flex items-center gap-1 text-sm">
          <Switch checked={enabledOnly} onCheckedChange={setEnabledOnly} aria-label="Enabled only" />
          <span aria-hidden>Enabled only</span>
        </div>
        <input
          type="search"
          aria-label="Search loops"
          placeholder="Search loops…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className={cn(field, "w-full @2xl:w-56")}
        />
        <span className="hidden flex-1 @2xl:block" />
        <Button onClick={() => onNewLoop?.()}>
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
              <LoopRow key={l.id} loop={l} now={now} tz={tz} />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

"use client";
// Shared leaves of the Loops page: leaf countdown/time text on the shared clock, and the recent-runs list (the table's expanded row and the detail panel).
import type { ReactNode } from "react";
import { useOpenThread } from "../../../shared/chat-bar/bar-open";
import { Button } from "../../../shared/ui/button";
import { StateBlock } from "../../../shared/ui/page";
import { RunDot, useMinute, useNow } from "./live";
import { useLoopRuns } from "../hooks";
import { countdown, formatWhen, historyRuns, runDuration, type Run } from "../model";

export function Countdown({ at }: { at: string }): ReactNode {
  return <>{countdown(Date.parse(at), useNow())}</>;
}
export function When({ iso, tz }: { iso: string; tz: string }): ReactNode {
  return <>{formatWhen(iso, useMinute(), tz)}</>;
}
function LiveElapsed({ run }: { run: Run }): ReactNode {
  return <>{runDuration(run, useNow())}</>;
}
function FinishedElapsed({ run }: { run: Run }): ReactNode {
  return <>{runDuration(run, useMinute())}</>;
}
/** A running run ticks each second; a finished row only needs the minute clock. */
function Elapsed({ run }: { run: Run }): ReactNode {
  return run.status === "running" ? <LiveElapsed run={run} /> : <FinishedElapsed run={run} />;
}
function CompactRunLine({ run, tz }: { run: Run; tz: string }): ReactNode {
  const open = useOpenThread();
  return (
    <li className="flex flex-col gap-0.5 border-b border-border/40 py-2 text-xs">
      <span className="flex items-center gap-1.5">
        <RunDot status={run.status} />
        <span>{run.status}</span>
        <span className="text-muted-foreground">· {run.startedAt ? <When iso={run.startedAt} tz={tz} /> : "—"}</span>
      </span>
      <span className="flex items-center gap-2 text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">
          <Elapsed run={run} />
          {run.summary ? ` · ${run.summary}` : ""}
        </span>
        {run.threadId ? (
          <button type="button" className="min-h-(--hit) shrink-0 underline-offset-2 hover:underline" onClick={() => open(run.threadId!)}>
            Open thread
          </button>
        ) : null}
      </span>
    </li>
  );
}
function RunLine({ run, tz }: { run: Run; tz: string }): ReactNode {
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

export function History({ id, current, tz, compact }: { id: string; current?: Run; tz: string; compact?: boolean }): ReactNode {
  const q = useLoopRuns(id);
  if (q.error) return <StateBlock kind="error" text="Could not load runs" onRetry={() => void q.refresh()} />;
  if (!q.data) return <StateBlock kind="loading" text="Loading runs" inline />;
  const runs = historyRuns(current, q.data);
  if (runs.length === 0) return <StateBlock kind="empty" text="No runs yet" />;
  return (
    <ul aria-label="Recent runs" className={compact ? "" : "px-4 @2xl:pl-14"}>
      {runs.map((r) => (compact ? <CompactRunLine key={r.runId} run={r} tz={tz} /> : <RunLine key={r.runId} run={r} tz={tz} />))}
    </ul>
  );
}

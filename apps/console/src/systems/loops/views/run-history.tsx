"use client";
// Shared leaves of the Loops page: leaf countdown/time text on the shared clock, and the recent-runs list (the table's expanded row and the detail panel).
import type { ReactNode } from "react";
import { tierLabel } from "../../../shared/chat-bar/model-picker-rules";
import { useModelCatalog } from "../../../shared/query/frame-hooks";
import { StateBlock } from "../../../shared/ui/page";
import { OpenThreadLink } from "./thread-link";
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
type ModelName = (model: NonNullable<Run["model"]>) => string;

/** The model a run used, or that the picked one failed; empty for a run without a model. */
function modelText({ model, fallbackFrom }: Run, name: ModelName): string {
  if (!fallbackFrom) return model ? name(model) : "";
  return `${name(fallbackFrom)} failed, used the default${model ? ` ${name(model)}` : ""}`;
}

function CompactRunLine({ run, tz, name }: { run: Run; tz: string; name: ModelName }): ReactNode {
  const used = modelText(run, name);
  return (
    <li className="flex flex-col gap-0.5 border-b border-border/40 py-2 text-xs">
      <span className="flex items-center gap-1.5">
        <RunDot status={run.status} />
        <span>{run.status}</span>
        <span className="text-muted-foreground">· {run.startedAt ? <When iso={run.startedAt} tz={tz} /> : "—"}</span>
      </span>
      {used ? <span className="break-words text-muted-foreground">{used}</span> : null}
      <span className="flex items-center gap-2 text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">
          <Elapsed run={run} />
          {run.summary ? ` · ${run.summary}` : ""}
        </span>
        {run.threadId ? <OpenThreadLink threadId={run.threadId} className="min-h-(--hit)" /> : null}
      </span>
    </li>
  );
}
function RunLine({ run, tz, name }: { run: Run; tz: string; name: ModelName }): ReactNode {
  const used = modelText(run, name);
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
      {/* Its own line under the summary column, so the columns line up with and without it. */}
      {used ? <span className="col-span-2 min-w-0 break-words text-muted-foreground @2xl:order-last @2xl:col-span-2 @2xl:col-start-4">{used}</span> : null}
      {run.threadId ? <OpenThreadLink threadId={run.threadId} className="min-h-(--hit) @2xl:min-h-0" /> : <span />}
    </li>
  );
}

function RunList({ runs, tz, compact }: { runs: Run[]; tz: string; compact?: boolean }): ReactNode {
  // One catalog for the whole list, the wolf's own as in the chat's model menu: it also names that machine's plug-in models.
  const catalog = useModelCatalog(runs[0]!.wolf).data ?? [];
  const name: ModelName = (m) => tierLabel(catalog, m.id, m.provider);
  return (
    <ul aria-label="Recent runs" className={compact ? "" : "px-4 @2xl:pl-14"}>
      {runs.map((r) => (compact ? <CompactRunLine key={r.runId} run={r} tz={tz} name={name} /> : <RunLine key={r.runId} run={r} tz={tz} name={name} />))}
    </ul>
  );
}

export function History({ id, current, tz, compact }: { id: string; current?: Run; tz: string; compact?: boolean }): ReactNode {
  const q = useLoopRuns(id);
  if (q.error) return <StateBlock kind="error" text="Could not load runs" onRetry={() => void q.refresh()} />;
  if (!q.data) return <StateBlock kind="loading" text="Loading runs" inline />;
  const runs = historyRuns(current, q.data);
  if (runs.length === 0) return <StateBlock kind="empty" text="No runs yet" />;
  return <RunList runs={runs} tz={tz} {...(compact ? { compact } : {})} />;
}

"use client";
// The Now strip: one card per loop whose current run is running or waiting.
import type { ReactNode } from "react";
import { useOpenThread } from "../../../shared/chat-bar/bar-open";
import { Button } from "../../../shared/ui/button";
import { cn } from "../../../shared/ui/cn";
import { clock, countdown, hhmm, nowStripLoops, progressFraction, type LoopItem, type Run } from "../model";
import { RunDot, useNow } from "./live";

function RunningLine({ run, capMinutes }: { run: Run; capMinutes: number }): ReactNode {
  const now = useNow();
  const frac = progressFraction(run, capMinutes, now);
  const elapsed = run.startedAt ? now - Date.parse(run.startedAt) : 0;
  return (
    <>
      <p className="text-xs text-muted-foreground tabular-nums">
        {run.wolf} · running {clock(elapsed)} / {clock(capMinutes * 60_000)} cap
      </p>
      <div
        role="progressbar"
        aria-label="Elapsed of cap"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(Math.min(1, frac) * 100)}
        aria-valuetext={`${Math.round(Math.min(1, frac) * 100)}% of the ${capMinutes} minute cap`}
        className="h-1 overflow-hidden rounded-full bg-muted"
      >
        <div className={cn("h-full", frac > 1 ? "bg-destructive" : "bg-primary")} style={{ width: `${Math.min(1, frac) * 100}%` }} />
      </div>
    </>
  );
}

function WaitingLine({ run, tz }: { run: Run; tz: string }): ReactNode {
  const now = useNow();
  const drops = run.dropsAt ? Date.parse(run.dropsAt) : undefined;
  const reason = run.reason === "offline" ? "offline" : "wolf busy";
  return (
    <p className="text-xs text-muted-foreground tabular-nums">
      {run.wolf} · waiting: {reason}
      {drops
        ? ` · drops at ${hhmm(drops, tz)} · ${countdown(drops, now, { seconds: false })}`
        : ` · waits until ${run.reason === "offline" ? "the wolf is back" : "the wolf is free"}`}
    </p>
  );
}

function Card({ loop, run, tz }: { loop: LoopItem; run: Run; tz: string }): ReactNode {
  const open = useOpenThread();
  return (
    <li
      className={cn(
        "flex min-w-0 flex-col gap-1.5 rounded-md border border-l-[3px] border-border bg-card p-3",
        run.status === "running" ? "border-l-primary" : "border-l-warning",
      )}
      data-testid="now-card"
    >
      <div className="flex items-center gap-2">
        <RunDot status={run.status} />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{loop.title}</span>
        {run.status === "running" && run.threadId ? (
          <Button variant="ghost" size="sm" className="min-h-(--hit) @2xl:min-h-0" onClick={() => open(run.threadId!)}>
            Open thread
          </Button>
        ) : null}
      </div>
      {run.status === "running" ? <RunningLine run={run} capMinutes={loop.durationMinutes} /> : <WaitingLine run={run} tz={tz} />}
    </li>
  );
}

export function NowStrip({ loops, tz }: { loops: readonly LoopItem[]; tz: string }): ReactNode {
  const cards = nowStripLoops(loops);
  return (
    <section aria-label="Now" className="border-b border-border px-4 py-3.5">
      <h2 className="mb-2 text-xs font-medium text-muted-foreground uppercase">Now · {cards.length}</h2>
      {cards.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing running</p>
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fit,minmax(18rem,1fr))] gap-2">
          {cards.map((l) => (
            <Card key={l.id} loop={l} run={l.current!} tz={tz} />
          ))}
        </ul>
      )}
    </section>
  );
}

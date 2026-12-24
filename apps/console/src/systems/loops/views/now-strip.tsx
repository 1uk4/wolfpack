"use client";
// The Now strip: one card per loop whose current run is running or waiting.
import type { ReactNode } from "react";
import { useOpenThread } from "../../../shared/chat-bar/bar-open";
import { Button } from "../../../shared/ui/button";
import { cn } from "../../../shared/ui/cn";
import { clock, countdown, hhmm, nowStripLoops, progressFraction, type LoopItem } from "../model";
import { RunDot, useNow } from "./live";

function RunningLine({ loop }: { loop: LoopItem }): ReactNode {
  const now = useNow();
  const run = loop.current!;
  const frac = progressFraction(run, loop.durationMinutes, now);
  const elapsed = run.startedAt ? now - Date.parse(run.startedAt) : 0;
  return (
    <>
      <p className="text-xs text-muted-foreground tabular-nums">
        {run.wolf} · running {clock(elapsed)} / {clock(loop.durationMinutes * 60_000)} cap
      </p>
      <div
        role="progressbar"
        aria-label="Elapsed of cap"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(Math.min(1, frac) * 100)}
        className="h-1 overflow-hidden rounded-full bg-muted"
      >
        <div className={cn("h-full", frac > 1 ? "bg-destructive" : "bg-primary")} style={{ width: `${Math.min(1, frac) * 100}%` }} />
      </div>
    </>
  );
}

function WaitingLine({ loop, tz }: { loop: LoopItem; tz?: string }): ReactNode {
  const now = useNow();
  const run = loop.current!;
  const drops = run.dropsAt ? Date.parse(run.dropsAt) : undefined;
  const reason = run.reason === "offline" ? "offline" : "wolf busy";
  return (
    <p className="text-xs text-muted-foreground tabular-nums">
      {run.wolf} · waiting: {reason}
      {drops
        ? ` · drops at ${hhmm(drops, tz)} · ${countdown(drops, now).replace(/ \d+s$/, "")}`
        : ` · waits until ${run.reason === "offline" ? "the wolf is back" : "the wolf is free"}`}
    </p>
  );
}

function Card({ loop, tz }: { loop: LoopItem; tz?: string }): ReactNode {
  const open = useOpenThread();
  const run = loop.current!;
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
      {run.status === "running" ? <RunningLine loop={loop} /> : <WaitingLine loop={loop} tz={tz} />}
    </li>
  );
}

export function NowStrip({ loops, tz }: { loops: readonly LoopItem[]; tz?: string }): ReactNode {
  const cards = nowStripLoops(loops);
  return (
    <section aria-label="Now" className="border-b border-border px-4 py-3.5">
      <h2 className="mb-2 text-xs font-medium text-muted-foreground uppercase">Now · {cards.length}</h2>
      {cards.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing running</p>
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(18rem,1fr))] gap-2">
          {cards.map((l) => (
            <Card key={l.id} loop={l} tz={tz} />
          ))}
        </ul>
      )}
    </section>
  );
}

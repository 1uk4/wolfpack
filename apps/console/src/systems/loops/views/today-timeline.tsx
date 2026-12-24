"use client";
// The Today timeline: a 24h lane per loop, run dots by status, hollow dots for upcoming slots, a moving now-marker. Hidden on phone.
import { useMemo, type ReactNode } from "react";
import { cn } from "../../../shared/ui/cn";
import { Hint } from "../../../shared/ui/hint";
import { useTodayRuns } from "../hooks";
import { dayLabel, dayPercent, hhmm, laneDots, type LoopItem, type Run, type TimelineDot } from "../model";
import { useNow } from "./live";

const AXIS = [0, 4, 8, 12, 16, 20, 24];
const DOT: Record<TimelineDot["status"], string> = {
  ok: "bg-primary border-primary",
  failed: "bg-destructive border-destructive",
  skipped: "bg-muted-foreground/50 border-muted-foreground/50",
  running: "bg-primary border-primary",
  waiting: "bg-warning border-warning",
  scheduled: "bg-transparent border-muted-foreground",
};

function Dot({ loop, dot, nowMs, tz }: { loop: LoopItem; dot: TimelineDot; nowMs: number; tz?: string }): ReactNode {
  const time = hhmm(dot.at, tz);
  const what = dot.status === "scheduled" ? "Scheduled run" : (dot.summary ?? dot.status);
  const label = `${loop.title}, ${time}, ${dot.status === "scheduled" ? "scheduled" : dot.status}. ${what}`;
  return (
    <span className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2" style={{ left: `${dayPercent(dot.at, nowMs, tz)}%` }}>
      <Hint label={`${loop.title} · ${time} · ${dot.status === "scheduled" ? "scheduled" : dot.status} · ${what}`}>
        <button
          type="button"
          aria-label={label}
          data-loop-dot={dot.status === "running" || dot.status === "waiting" ? dot.status : undefined}
          className="hit-area inline-flex size-4 items-center justify-center rounded-full"
        >
          <span className={cn("size-2.5 rounded-full border-2", DOT[dot.status])} />
        </button>
      </Hint>
    </span>
  );
}

function Lane({ loop, runs, nowMs, tz }: { loop: LoopItem; runs: readonly Run[]; nowMs: number; tz?: string }): ReactNode {
  const minute = Math.floor(nowMs / 60_000) * 60_000; // recompute the slots once a minute, not every second
  const dots = useMemo(() => laneDots(loop, runs, minute, tz), [loop, runs, minute, tz]);
  return (
    <li className={cn("grid grid-cols-[10rem_1fr] items-center gap-3", !loop.loop.enabled && "opacity-50")}>
      <span className="truncate text-xs">{loop.title}</span>
      <div className="relative h-7 border-b border-border/40">
        {dots.map((d) => (
          <Dot key={d.key} loop={loop} dot={d} nowMs={nowMs} tz={tz} />
        ))}
      </div>
    </li>
  );
}

export function TodayTimeline({ loops, tz }: { loops: readonly LoopItem[]; tz?: string }): ReactNode {
  const nowMs = useNow();
  const ids = useMemo(() => loops.map((l) => l.id), [loops]);
  const runs = useTodayRuns(ids).data ?? {};
  if (loops.length === 0) return null;
  const pct = dayPercent(nowMs, nowMs, tz);
  return (
    <section aria-label="Today" className="hidden border-b border-border px-4 py-3.5 @2xl:block">
      <h2 className="mb-2 text-xs font-medium text-muted-foreground uppercase">Today · {dayLabel(nowMs, tz)}</h2>
      <div className="relative pb-5">
        <div className="grid grid-cols-[10rem_1fr] gap-3">
          <span />
          <div className="relative h-4 text-[10px] text-muted-foreground tabular-nums">
            {AXIS.map((h) => (
              <span key={h} className="absolute -translate-x-1/2" style={{ left: `${(h / 24) * 100}%` }}>
                {String(h).padStart(2, "0")}
              </span>
            ))}
          </div>
        </div>
        <ul className="flex flex-col">
          {loops.map((l) => (
            <Lane key={l.id} loop={l} runs={runs[l.id] ?? []} nowMs={nowMs} tz={tz} />
          ))}
        </ul>
        <div className="pointer-events-none absolute inset-y-0 left-[calc(10rem+0.75rem)] right-0">
          <div className="absolute inset-y-0 w-px bg-primary loop-now-marker" style={{ left: `${pct}%` }}>
            <span className={cn("absolute top-full mt-0.5 whitespace-nowrap text-[10px] text-primary tabular-nums", pct > 90 ? "right-1" : "left-1")}>
              now {hhmm(nowMs, tz)}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}

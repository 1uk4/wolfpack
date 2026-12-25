"use client";
// The Today timeline: a 24h lane per loop, run dots by status, hollow dots for upcoming slots, a moving now-marker. Hidden on phone.
import { memo, useMemo, type ReactNode } from "react";
import { cn } from "../../../shared/ui/cn";
import { Hint } from "../../../shared/ui/hint";
import { useTodayRuns } from "../hooks";
import {
  axisTicks,
  dayBounds,
  dayLabel,
  dayPercent,
  hhmm,
  laneDots,
  loopsWithRunsToday,
  zoneLabel,
  type Day,
  type LoopItem,
  type Run,
  type TimelineDot,
} from "../model";
import { useMinute, useNow } from "./live";

const EMPTY: readonly Run[] = [];

const DOT: Record<TimelineDot["status"], string> = {
  ok: "bg-primary border-primary",
  failed: "bg-destructive border-destructive",
  skipped: "bg-muted-foreground/50 border-muted-foreground/50",
  running: "bg-primary border-primary",
  waiting: "bg-warning border-warning",
  scheduled: "bg-transparent border-muted-foreground",
};

const Dot = memo(function Dot({ title, dot, day, tz }: { title: string; dot: TimelineDot; day: Day; tz: string }): ReactNode {
  const time = hhmm(dot.at, tz);
  const scheduled = dot.status === "scheduled";
  const what = scheduled ? "Scheduled run" : (dot.summary ?? dot.status);
  return (
    <span className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2" style={{ left: `${dayPercent(dot.at, day)}%` }}>
      <Hint label={`${title} · ${time} · ${scheduled ? "scheduled" : dot.status} · ${what}`}>
        <button
          type="button"
          aria-label={`${title}, ${time}, ${scheduled ? "scheduled" : dot.status}. ${what}`}
          // Only real runs are tab stops: a */15 loop would otherwise add 96. Scheduled dots still show the hint on hover.
          tabIndex={scheduled ? -1 : undefined}
          data-loop-dot={dot.status === "running" || dot.status === "waiting" ? dot.status : undefined}
          className="hit-area inline-flex size-4 items-center justify-center rounded-full"
        >
          <span className={cn("size-2.5 rounded-full border-2", DOT[dot.status])} />
        </button>
      </Hint>
    </span>
  );
});

const Lane = memo(function Lane({ loop, runs, minute, day, tz }: { loop: LoopItem; runs: readonly Run[]; minute: number; day: Day; tz: string }): ReactNode {
  const dots = useMemo(() => laneDots(loop, runs, minute, day, tz), [loop, runs, minute, day, tz]);
  return (
    <li className={cn("grid grid-cols-[10rem_1fr] items-center gap-3", !loop.loop.enabled && "opacity-50")}>
      <span className="truncate text-xs">{loop.title}</span>
      <div className="relative h-7 border-b border-border/40">
        {dots.map((d) => (
          <Dot key={d.key} title={loop.title} dot={d} day={day} tz={tz} />
        ))}
      </div>
    </li>
  );
});

/** The now-marker and its label: the only part that ticks every second. */
function NowMarker({ day, tz }: { day: Day; tz: string }): ReactNode {
  const nowMs = useNow();
  const pct = dayPercent(nowMs, day);
  return (
    <div className="pointer-events-none absolute inset-y-0 left-[calc(10rem+0.75rem)] right-0">
      <div className="absolute inset-y-0 w-px bg-primary loop-now-marker" style={{ left: `${pct}%` }}>
        <span className={cn("absolute top-full mt-0.5 whitespace-nowrap text-[10px] text-primary tabular-nums", pct > 90 ? "right-1" : "left-1")}>
          now {hhmm(nowMs, tz)} {zoneLabel(tz, nowMs)}
        </span>
      </div>
    </div>
  );
}

export function TodayTimeline({ loops, tz }: { loops: readonly LoopItem[]; tz: string }): ReactNode {
  const minute = useMinute();
  const bounds = dayBounds(minute, tz);
  // Only loops that can have a run today are asked for: enabled, running, or last ended today.
  const ids = useMemo(() => loopsWithRunsToday(loops, { start: bounds.start, end: bounds.end }).map((l) => l.id), [loops, bounds.start, bounds.end]);
  const runs = useTodayRuns(ids).data ?? {};
  // Stable between minutes (and across the day) so the memoised lanes and dots skip re-rendering.
  const day = useMemo<Day>(() => ({ start: bounds.start, end: bounds.end }), [bounds.start, bounds.end]);
  if (loops.length === 0) return null;
  return (
    <section aria-label="Today" className="hidden border-b border-border px-4 py-3.5 @2xl:block">
      <h2 className="mb-2 text-xs font-medium text-muted-foreground uppercase">Today · {dayLabel(minute, tz)}</h2>
      <div className="relative pb-5">
        <div className="grid grid-cols-[10rem_1fr] gap-3">
          <span />
          <div className="relative h-4 text-[10px] text-muted-foreground tabular-nums">
            {axisTicks(day, tz).map((t) => (
              <span key={t.at} className="absolute -translate-x-1/2" style={{ left: `${dayPercent(t.at, day)}%` }}>
                {t.label}
              </span>
            ))}
            <span className="absolute right-0 top-0 translate-x-full pl-1">{zoneLabel(tz, minute)}</span>
          </div>
        </div>
        <ul className="flex flex-col">
          {loops.map((l) => (
            <Lane key={l.id} loop={l} runs={runs[l.id] ?? EMPTY} minute={minute} day={day} tz={tz} />
          ))}
        </ul>
        <NowMarker day={day} tz={tz} />
      </div>
    </section>
  );
}

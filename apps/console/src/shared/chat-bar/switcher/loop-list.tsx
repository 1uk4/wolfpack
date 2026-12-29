"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRightIcon } from "lucide-react";
import { cn } from "../../ui/cn";
import { WorkingShimmer } from "../../ui/working-shimmer";
import type { MenuLoop, MenuLoops } from "./menu-data";

function lastRunTime(iso: string, timeZone: string): string {
  const day = (d: Date) => d.toLocaleDateString("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short" });
  const at = new Date(iso);
  const time = at.toLocaleTimeString("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).toLowerCase();
  return `${day(at) === day(new Date()) ? "Today" : day(at)} ${time}`;
}

const ROW =
  "flex h-(--control-h) w-full min-w-0 items-center gap-2 rounded-md px-2.5 text-left font-prose text-sm hover:bg-accent/60 focus-visible:bg-accent focus-visible:outline-none disabled:opacity-60 max-md:h-11";

export function LoopList({
  wolfLoops,
  loops,
  hex,
  onAttach,
  onPage,
}: {
  wolfLoops: MenuLoop[];
  loops: MenuLoops;
  hex: string | undefined;
  onAttach: ((threadId: string) => void) | undefined;
  onPage: () => void;
}): ReactNode {
  const [opening, setOpening] = useState<{ id: string; failed: boolean } | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  const open = async (loop: MenuLoop) => {
    setOpening({ id: loop.id, failed: false });
    try {
      const threadId = await loops.latest(loop);
      if (!mounted.current) return;
      if (threadId) onAttach?.(threadId);
      else onPage();
    } catch {
      if (mounted.current) setOpening({ id: loop.id, failed: true });
    }
  };
  const state = (l: MenuLoop) => {
    if (opening?.id === l.id && opening.failed) return <small className="shrink-0 text-xs text-status-error">Couldn't open</small>;
    if (l.waiting) return <small className="shrink-0 text-xs text-status-attention">1 waiting</small>;
    if (l.working || opening?.id === l.id) return <WorkingShimmer size="inline" working color={hex ?? "currentColor"} />;
    const text = l.lastAt ? lastRunTime(l.lastAt, loops.timezone) : l.queued ? "Queued" : "Not run yet";
    return <small className="shrink-0 text-xs text-muted-foreground">{text}</small>;
  };
  return (
    <>
      {wolfLoops.map((l) => (
        <button
          key={l.id}
          type="button"
          data-testid="den-thread"
          data-loop={l.id}
          aria-current={l.id === loops.currentId ? "true" : undefined}
          disabled={!onAttach}
          onClick={() => void open(l)}
          className={cn(ROW, l.id === loops.currentId && "bg-accent")}
        >
          <span className="min-w-0 flex-1 truncate">{l.title}</span>
          {state(l)}
        </button>
      ))}
      <button type="button" data-testid="den-thread" data-all-runs="" onClick={onPage} className={cn(ROW, "text-muted-foreground")}>
        <span data-testid="den-all-runs" className="min-w-0 flex-1 truncate">
          All runs
        </span>
        <ArrowRightIcon aria-hidden className="size-4 shrink-0" />
      </button>
    </>
  );
}

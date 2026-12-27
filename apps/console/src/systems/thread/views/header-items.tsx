"use client";
// TH-01.13: the header items between the title and the menu: the turn timer.
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { formatElapsed } from "../model/children";
import type { ThreadPageCtx } from "./extension-points";

/** Live elapsed time of the running turn, from the server's start. Nothing while idle or when the server sends no start. */
export function TurnTimer({ ctx }: { ctx: ThreadPageCtx }): ReactNode {
  const iso = ctx.snapshot.thread?.turnStartedAt;
  const running = ctx.snapshot.status === "streaming" || ctx.snapshot.status === "submitted";
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running || !iso) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running, iso]);
  const start = iso ? Date.parse(iso) : NaN;
  if (!running || Number.isNaN(start)) return null;
  return (
    <span data-testid="turn-timer" title="Time the current turn has been running" className="shrink-0 text-xs tabular-nums text-muted-foreground">
      {formatElapsed(now - start)}
    </span>
  );
}

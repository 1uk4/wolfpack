"use client";
import { useEffect, useState, type ReactNode } from "react";
import type { WatchState } from "../api";
import { useThreadTurnEnd } from "../hooks";
import { useHeldAnimation } from "../../../shared/ui/window-active";
import { durationText, threadLine } from "../../../shared/thread/thread-state";
import { ConnectionBadge } from "./connection-badge";

/** What the state beside the title is read from. */
export interface StatusFacts {
  turnStartedAt?: string | undefined;
  compacting?: boolean;
  /** Questions waiting for the owner. */
  questions?: number;
}

/**
 * The thread's state for the standard pane header, next to the title: needs you, compacting, working with its time, or idle,
 * and the live-follow badge. The figures are ThreadStats; this also has the cost read again when a turn ends.
 */
export function ThreadStatus({
  threadId,
  working,
  state,
  facts = {},
  activity,
}: {
  threadId: string;
  working: boolean;
  state: WatchState;
  facts?: StatusFacts;
  /** What the turn is doing now (Thinking…, Writing bash…); Working… when absent. */ activity?: string | null;
}): ReactNode {
  useThreadTurnEnd(threadId, working);
  const held = useHeldAnimation();
  const questions = facts.questions ?? 0;
  const line = threadLine({
    status: working ? "busy" : questions > 0 ? "needs-you" : "idle",
    turnStartedAt: facts.turnStartedAt,
    compactingSince: facts.compacting ? "unknown" : undefined,
  });
  const [now, setNow] = useState(() => Date.now());
  const since = line?.since;
  useEffect(() => {
    if (!since) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(t);
  }, [since]);
  const label =
    line?.kind === "needs-you"
      ? `Needs you${questions > 0 ? ` · ${questions} ${questions === 1 ? "question" : "questions"}` : ""}`
      : line?.kind === "compacting"
        ? "Compacting…"
        : line?.kind === "working"
          ? (activity ?? "Working…")
          : "Idle";
  const time = line?.kind === "working" ? durationText(since, now) : "";
  return (
    <span data-testid="thread-status" className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
      <span
        data-testid="thread-working"
        style={held}
        {...(line?.kind === "working" ? { "data-ws-text": "" } : {})}
        className={`truncate ${line?.kind === "needs-you" ? "text-status-attention" : ""}`}
      >
        {label}
      </span>
      {time && (
        <span data-testid="turn-time" className="shrink-0 tabular-nums">
          {time}
        </span>
      )}
      <ConnectionBadge state={state} />
    </span>
  );
}

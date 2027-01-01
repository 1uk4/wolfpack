"use client";
import { useEffect, useState, type ReactNode } from "react";
import type { WatchState } from "../api";
import { useThreadTurnEnd } from "../hooks";
import { useHeldAnimation } from "../../../shared/ui/window-active";
import { durationText, threadLine } from "../../../shared/thread/thread-state";
import { ConnectionBadge } from "./connection-badge";

export interface StatusFacts {
  turnStartedAt?: string | undefined;
  compacting?: boolean;
  questions?: number;
  needsYou?: boolean;
}

/** The state next to the pane title. It also has the cost read again when a turn ends; the figures are ThreadStats. */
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
    status: facts.needsYou || questions > 0 ? "needs-you" : working ? "busy" : "idle",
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
    line?.kind === "needs-you" ? "Needs you" : line?.kind === "compacting" ? "Compacting…" : line?.kind === "working" ? (activity ?? "Working…") : "Idle";
  const time = line?.kind === "working" ? durationText(since, now) : "";
  return (
    <span data-testid="thread-status" className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
      <span
        data-testid="thread-working"
        style={held}
        {...(line?.kind === "working" ? { "data-ws-text": "" } : {})}
        className={`max-w-[24ch] truncate ${line?.kind === "needs-you" ? "text-status-attention" : ""}`}
      >
        {label}
        {line?.kind === "needs-you" && questions > 0 && (
          <span className="@max-[480px]/pane:hidden">{` · ${questions} ${questions === 1 ? "question" : "questions"}`}</span>
        )}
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

"use client";
import { CircleDollarSign } from "lucide-react";
import type { ReactNode } from "react";
import type { WatchState } from "../api";
import { useThreadCost, useThreadTurnEnd } from "../hooks";
import { useHeldAnimation } from "../../../shared/ui/window-active";
import { costLabel } from "../model/thread-meta";
import { ConnectionBadge } from "./connection-badge";

/**
 * The thread's status for the standard pane header, next to the title: working or idle, the cost, and the live-follow badge.
 * The wolf mark (a shimmer while working) is the header's leading icon, so this draws none. The cost (GET /v1/threads/:id/cost)
 * is read again when the turn ends. No git row, no model tier.
 */
/** `timer` (the running turn's elapsed time) sits right after the Working text. */
export function ThreadStatus({
  threadId,
  working,
  state,
  timer,
  activity,
}: {
  threadId: string;
  working: boolean;
  state: WatchState;
  timer?: ReactNode;
  /** What the turn is doing now (Thinking…, Writing bash…); Working… when absent. */ activity?: string | null;
}): ReactNode {
  const cost = useThreadCost(threadId).data ?? null;
  useThreadTurnEnd(threadId, working);
  const held = useHeldAnimation();
  return (
    <span data-testid="thread-status" className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
      <span data-testid="thread-working" style={held} {...(working ? { "data-ws-text": "" } : {})}>
        {working ? (activity ?? "Working…") : "Idle"}
      </span>
      {timer}
      {cost && (
        <span data-testid="thread-cost" title={costLabel(cost)} className="flex min-w-0 items-center gap-1">
          <CircleDollarSign aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="truncate">{costLabel(cost)}</span>
        </span>
      )}
      <ConnectionBadge state={state} />
    </span>
  );
}

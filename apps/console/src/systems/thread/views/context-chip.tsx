"use client";
import type { ThreadContext } from "@wolfpack/protocol";
import { CircleDot, Hourglass, Loader2 } from "lucide-react";
import { useSyncExternalStore, type ReactNode } from "react";
import { cn } from "../../../shared/ui/cn";
import { formatTokens } from "../../../shared/ui/format-tokens";
import { isPanelOpen, setPanelOpen, subscribePanelOpen } from "../model/panel-host";
import { contextTitle, contextView, type TurnState } from "../model/thread-context";

const STATE_LABEL: Record<TurnState, string> = { idle: "Idle", working: "Working", waiting: "Waiting on you" };

/** The context row under the header: a fill bar, the token count (toggles the Memory panel), the turn state, and Compact. The rest is in the tooltip. */
export function ContextChip({
  context,
  state = "idle",
  turnRunning,
  busy,
  error,
  onCompact,
}: {
  context: ThreadContext;
  state?: TurnState;
  turnRunning: boolean;
  busy: boolean;
  error: string | null;
  onCompact(): void;
}): ReactNode {
  const view = contextView(context);
  const panelOpen = useSyncExternalStore(subscribePanelOpen, isPanelOpen, () => true);
  const compacting = context.compacting;
  const failure = error ?? (context.compactError ? `Compaction failed: ${context.compactError}` : null);
  const Icon = state === "working" ? Loader2 : state === "waiting" ? Hourglass : CircleDot;
  const pct = Math.min(100, view.percent ?? 0);
  return (
    <div data-testid="context-bar" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 text-xs text-muted-foreground md:px-4">
      {view.percent !== null && (
        <div
          role="progressbar"
          aria-label="Context used"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={view.percent}
          className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-muted"
        >
          <div className={cn("h-full rounded-full bg-foreground/60", view.warn && "bg-amber-500")} style={{ width: `${pct}%` }} />
        </div>
      )}
      <button
        type="button"
        data-testid="context-chip"
        aria-label="Context"
        aria-pressed={panelOpen}
        title={contextTitle(context)}
        onClick={() => setPanelOpen(!panelOpen)}
        data-warn={view.warn || undefined}
        className={cn("min-h-11 rounded-md px-1 tabular-nums hover:bg-muted", view.warn && "text-amber-600 dark:text-amber-400")}
      >
        {formatTokens(context.tokens)}
      </button>
      <span data-testid="turn-state" role="img" aria-label={STATE_LABEL[state]} title={STATE_LABEL[state]} className="flex shrink-0 items-center">
        <Icon className={cn("size-3.5", state === "working" && "animate-spin motion-reduce:animate-none")} aria-hidden="true" />
      </span>
      {compacting && <span role="status">Compacting…</span>}
      <button
        type="button"
        aria-label="Compact the context"
        disabled={turnRunning || compacting || busy}
        onClick={onCompact}
        className="inline-flex min-h-11 items-center rounded-md px-2 hover:bg-muted hover:text-foreground disabled:opacity-50"
      >
        Compact
      </button>
      {failure && (
        <span role="alert" className="text-destructive">
          {failure}
        </span>
      )}
    </div>
  );
}

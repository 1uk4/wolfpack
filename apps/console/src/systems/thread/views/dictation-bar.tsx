"use client";
// The strip shown while dictating: a level meter, a live indication and Stop.
import { Loader2Icon, SquareIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { DictationPhase } from "../model/dictation";

const CELLS = 24;

export function DictationBar({ phase, level, error, onStop }: { phase: DictationPhase; level: number; error: string | null; onStop(): void }): ReactNode {
  if (phase === "idle")
    return error ? (
      <p role="alert" data-testid="dictation-error" className="px-1 text-xs text-destructive">
        {error}
      </p>
    ) : null;
  const lit = Math.round(level * CELLS);
  const label = phase === "connecting" ? "Connecting…" : phase === "stopping" ? "Finishing…" : "Listening";
  return (
    <div data-testid="dictation-bar" data-phase={phase} className="flex items-center gap-2 px-1">
      <span className="flex h-6 flex-1 items-center gap-px" aria-hidden>
        {Array.from({ length: CELLS }, (_, i) => (
          <span key={i} className={i < lit ? "h-full flex-1 rounded-sm bg-(color:--thread-accent)" : "h-1/3 flex-1 rounded-sm bg-muted"} />
        ))}
      </span>
      <span role="status" className="text-xs text-muted-foreground">
        {label}
      </span>
      <button
        type="button"
        data-testid="dictation-stop"
        aria-label="Stop dictation"
        disabled={phase === "stopping"}
        onClick={onStop}
        className="flex size-11 shrink-0 items-center justify-center rounded-md bg-secondary text-foreground transition-colors hover:bg-accent disabled:opacity-40 md:size-10"
      >
        {phase === "stopping" ? <Loader2Icon className="size-4 animate-spin" /> : <SquareIcon className="size-4" />}
      </button>
    </div>
  );
}

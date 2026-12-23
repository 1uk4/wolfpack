"use client";
// The per-thread controls beside the send button: model tier and Auto-ship. Compact on purpose (SH-03.1: per-thread controls
// are the exception to the 44px phone rule).
import { useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { cn } from "../../../shared/ui/cn";
import { hitArea } from "../../../shared/ui/hit-area";
import type { ModelRow } from "@wolfpack/protocol";
import type { ThreadSettings } from "../model/thread-settings";

const TIERS = ["main", "smart", "fast"] as const;

export function ComposerControls({
  settings,
  models,
}: {
  settings: ThreadSettings;
  /** The hub's model catalog; its default model is the hint on the main tier. */ models?: readonly ModelRow[];
}): ReactNode {
  const mainHint = models?.find((m) => m.default)?.label;
  const state = useSyncExternalStore(settings.subscribe, settings.get, settings.get);
  return (
    <div data-testid="composer-controls" className="flex items-center gap-2 text-xs text-muted-foreground">
      <select
        aria-label="Model tier"
        value={state.tier}
        onChange={(e) => void settings.change({ tier: e.target.value as (typeof TIERS)[number] })}
        className={cn("h-7 rounded-md border border-input bg-background px-1.5 text-xs text-foreground outline-none focus:border-ring", hitArea)}
      >
        {TIERS.map((t) => (
          <option key={t} value={t}>
            {t === "main" && mainHint ? `main · ${mainHint}` : t}
          </option>
        ))}
      </select>
      {state.error && (
        <span role="alert" className="text-destructive">
          {state.error}
        </span>
      )}
    </div>
  );
}

"use client";
import type { ThreadContext } from "@wolfpack/protocol";
import { useSyncExternalStore, type ReactNode } from "react";
import { cn } from "../../../shared/ui/cn";
import { isPanelOpen, setPanelOpen, subscribePanelOpen } from "../model/panel-host";
import { contextView } from "../model/thread-context";

/** The context row under the header: tokens and percent of the window, and Compact next to it. */
export function ContextChip({ context, turnRunning, busy, error, onCompact }: { context: ThreadContext; turnRunning: boolean; busy: boolean; error: string | null; onCompact(): void }): ReactNode {
	const view = contextView(context);
	const panelOpen = useSyncExternalStore(subscribePanelOpen, isPanelOpen, () => true);
	const compacting = context.compacting;
	const failure = error ?? (context.compactError ? `Compaction failed: ${context.compactError}` : null);
	return (
		<div data-testid="context-bar" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 text-xs text-muted-foreground md:px-4">
			<button type="button" data-testid="context-chip" aria-label="Context" aria-pressed={panelOpen} title="Show or hide the Memory panel" onClick={() => setPanelOpen(!panelOpen)} data-warn={view.warn || undefined} className={cn("min-h-11 rounded-md px-1 tabular-nums hover:bg-muted", view.warn && "text-amber-600 dark:text-amber-400")}>{view.label}</button>
			{compacting && <span role="status">Compacting…</span>}
			<button type="button" aria-label="Compact the context" disabled={turnRunning || compacting || busy} onClick={onCompact} className="inline-flex min-h-11 items-center rounded-md px-2 hover:bg-muted hover:text-foreground disabled:opacity-50">Compact</button>
			{failure && <span role="alert" className="text-destructive">{failure}</span>}
		</div>
	);
}

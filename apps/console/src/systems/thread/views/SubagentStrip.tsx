"use client";
import { useEffect, useMemo, useState } from "react";
import { BotIcon, SquareIcon } from "lucide-react";
import type { SubagentSummary } from "@wolfpack/protocol";
import type { ThreadApi } from "../api";
import { activeChildren, childTimes, stateLabel } from "../model/children";
import { useSubagentModal } from "../model/subagent-opener";
import { useSubagentChildren } from "../model/use-subagent-children";
import { WorkingShimmer } from "../../../shared/ui/working-shimmer";
import { cn } from "../../../shared/ui/cn";

/** The unsettled children of a thread, one row each, above the composer. A row opens the child's transcript; Stop aborts it. */
export function SubagentStrip({ api, threadId, turnKey }: { api: ThreadApi; threadId: string; turnKey?: unknown }) {
	const read = useMemo(() => (api.listChildren ? (id: string) => api.listChildren!(id) : undefined), [api]);
	const { children } = useSubagentChildren(read, threadId, turnKey);
	const rows = activeChildren(children);
	const { openSubagent } = useSubagentModal();
	const [now, setNow] = useState(() => Date.now());
	const [stopError, setStopError] = useState<string | null>(null);
	const live = rows.length > 0;
	useEffect(() => {
		if (!live) return;
		const t = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(t);
	}, [live]);
	if (!live) return null;
	const stop = async (c: SubagentSummary) => {
		setStopError(null);
		try { await api.abort(c.id); } catch { setStopError(`Could not stop ${c.agent ?? "the agent"}.`); }
	};
	return (
		<div data-testid="subagent-strip" className="pointer-events-auto mb-2 overflow-hidden rounded-xl border border-l-2 border-l-(color:--thread-accent) bg-card text-xs">
			{rows.map((c) => {
				const t = childTimes(c, now);
				return (
					<div key={c.id} data-testid="subagent-row" data-state={c.state ?? ""} className="flex items-center gap-2 px-3 hover:bg-accent">
						<button type="button" onClick={() => openSubagent(c)} className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left">
							{c.state === "running" ? <WorkingShimmer size="inline" color="currentColor" /> : <BotIcon className="size-3 shrink-0 text-muted-foreground" />}
							<span className="shrink-0 font-medium">{c.agent ?? "agent"}</span>
							<span className="min-w-0 flex-1 truncate">{c.title}</span>
							<span className={cn("shrink-0", c.state === "failed" ? "text-destructive" : "text-muted-foreground")}>{stateLabel(c)}</span>
							<span className="shrink-0 tabular-nums text-muted-foreground">{t ? (t.turn ? `turn ${t.turn} · ${t.total}` : t.total) : "—"}</span>
						</button>
						<button type="button" aria-label={`Stop ${c.agent ?? "agent"}`} onClick={() => void stop(c)} className="flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1 rounded text-muted-foreground hover:text-foreground">
							<SquareIcon className="size-3" />
						</button>
					</div>
				);
			})}
			{stopError && <div role="alert" className="px-3 pb-2 text-destructive">{stopError}</div>}
		</div>
	);
}

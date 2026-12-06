"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { BotIcon, SquareIcon } from "lucide-react";
import type { SubagentSummary } from "@wolfpack/protocol";
import type { ThreadApi } from "../api";
import { childTimes, isSettled, stateLabel } from "../model/children";
import { formatTokens } from "../../../shared/ui/format-tokens";
import { DEFAULT_LINGER_MS, STRIP_ROW_PX, visibleStripRows } from "../model/strip-rows";
import { useSubagentModal } from "../model/subagent-opener";
import { useSubagentChildren } from "../model/use-subagent-children";
import { WorkingShimmer } from "../../../shared/ui/working-shimmer";
import { cn } from "../../../shared/ui/cn";

/** Re-render once a second while a child's clock runs or a settled row is still due to fold. */
function useNow(items: readonly SubagentSummary[], nowProp?: number): number {
	const [now, setNow] = useState(() => nowProp ?? Date.now());
	const ticking = nowProp === undefined && items.some((c) => c.state === "running" || c.state === "waiting" || (isSettled(c) && !!c.finishedAt && now - Date.parse(c.finishedAt) < DEFAULT_LINGER_MS));
	useEffect(() => {
		if (!ticking) return;
		setNow(Date.now());
		const t = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(t);
	}, [ticking]);
	return nowProp ?? now;
}

export function SubagentStripView({ items, now, onOpen, onStop }: { items: readonly SubagentSummary[]; now: number; onOpen: (child: SubagentSummary) => void; onStop: (child: SubagentSummary) => void }) {
	const shown = visibleStripRows(items, now);
	if (shown.length === 0) return null;
	return (
		<div data-testid="subagent-strip" className="pointer-events-auto mb-2 overflow-hidden rounded-xl border border-l-2 border-l-(color:--thread-accent) bg-card text-xs">
			{shown.map((c) => (
				<div key={c.id} data-testid="subagent-row" data-child={c.id} data-state={c.state ?? ""} className="flex items-center gap-2 px-3 hover:bg-accent" style={{ minHeight: STRIP_ROW_PX }}>
					<button type="button" data-testid="subagent-open" onClick={() => onOpen(c)} className="flex min-h-11 min-w-0 flex-1 items-center gap-2 py-1 text-left">
						{c.state === "running" ? <WorkingShimmer size="inline" color="currentColor" /> : <BotIcon className="size-3 shrink-0 text-muted-foreground" />}
						<span data-testid="subagent-agent" className="shrink-0 font-medium">{c.agent ?? "agent"}</span>
						<span data-testid="subagent-title" className="min-w-0 flex-1 truncate font-prose">{c.title}</span>
						{c.step && c.state === "running" && <span data-testid="subagent-step" className="min-w-0 shrink truncate text-muted-foreground">{c.step}</span>}
						<span data-testid="subagent-state" className={cn("shrink-0", c.state === "failed" ? "text-destructive" : "text-muted-foreground")}>{stateLabel(c)}</span>
						<ElapsedCell c={c} now={now} />
						<span data-testid="subagent-tokens" className="w-12 shrink-0 text-right tabular-nums text-muted-foreground">{c.tokens === undefined ? "—" : formatTokens(c.tokens)}</span>
					</button>
					{c.state === "running" && (
						<button type="button" data-testid="subagent-stop" aria-label={`Stop ${c.agent ?? "agent"}`} onClick={() => onStop(c)} className="flex min-h-11 shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-muted-foreground hover:bg-background hover:text-foreground">
							<SquareIcon className="size-3" />
							Stop
						</button>
					)}
				</div>
			))}
		</div>
	);
}

/** The status strip above the composer: one row per child of this thread. A row opens the subagent modal; Stop aborts the child's thread. */
export function SubagentStrip({ api, threadId, turnKey, now: nowProp }: { api: ThreadApi; threadId: string; turnKey?: unknown; now?: number }) {
	const read = useMemo(() => (api.listChildren ? (id: string) => api.listChildren!(id) : undefined), [api]);
	const { children } = useSubagentChildren(read, threadId, turnKey);
	const { openSubagent } = useSubagentModal();
	const now = useNow(children, nowProp);
	const [stopError, setStopError] = useState<string | null>(null);
	const states = children.map((c) => `${c.id}:${c.state}`).join();
	useEffect(() => setStopError(null), [states]);
	const stop = useCallback(async (c: SubagentSummary) => {
		setStopError(null);
		try { await api.abort(c.id); } catch { setStopError(`Could not stop ${c.agent ?? "the agent"}.`); }
	}, [api]);
	return (
		<>
			<SubagentStripView items={children} now={now} onOpen={openSubagent} onStop={(c) => void stop(c)} />
			{stopError && <div data-testid="subagent-stop-error" role="alert" className="pointer-events-auto mb-2 text-xs text-destructive">{stopError}</div>}
		</>
	);
}

/** The time cell: `turn 1m 12s · 14m` after a resume (turn first, the total muted), else the single total. */
function ElapsedCell({ c, now }: { c: SubagentSummary; now: number }) {
	const t = childTimes(c, now);
	if (!t?.turn) return <span data-testid="subagent-elapsed" className="w-14 shrink-0 text-right tabular-nums text-muted-foreground">{t?.total ?? "—"}</span>;
	return (
		<span data-testid="subagent-elapsed" title={`turn ${t.turn} · total ${t.total}`} className="w-40 shrink-0 whitespace-nowrap text-right tabular-nums text-muted-foreground">
			<span data-testid="subagent-elapsed-turn">turn {t.turn}</span>
			<span data-testid="subagent-elapsed-total" className="opacity-60"> · {t.total}</span>
		</span>
	);
}

"use client";
import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { Bot } from "lucide-react";
import type { SubagentSummary } from "@wolfpack/protocol";
import type { ThreadApi } from "../api";
import { activeChildren, childTimes, stateLabel } from "../model/children";
import { useSubagentChildren } from "../model/use-subagent-children";
import { SubagentModal } from "./SubagentModal";

/** A clock that ticks every second while `on`, so elapsed times move. */
function useNow(on: boolean): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!on) return;
		setNow(Date.now());
		const t = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(t);
	}, [on]);
	return now;
}

/**
 * The active sub-agents of a thread, one row each with its state and elapsed time. A settled child leaves the strip at once.
 * Tapping a row opens its transcript. Absent when the source cannot list children or none is active.
 * `turnKey` changes at turn end and reads the list again.
 */
export function SubagentStrip({ api, threadId, turnKey, busy }: { api: ThreadApi; threadId: string; turnKey?: unknown; busy?: boolean }): ReactNode {
	// Stable per api: a new function each render would restart the poll on every render.
	const read = useMemo(() => (api.listChildren ? (id: string) => api.listChildren!(id) : undefined), [api]);
	const { children } = useSubagentChildren(read, threadId, turnKey, busy);
	const [openId, setOpenId] = useState<string | null>(null);
	const active = activeChildren(children);
	const now = useNow(active.length > 0);
	const opened: SubagentSummary | undefined = openId ? children.find((c) => c.id === openId) : undefined;
	return (
		<>
			{active.length > 0 && (
				<ul data-testid="subagent-strip" aria-label="Sub-agents" className="mx-auto flex w-full max-w-3xl flex-col gap-1 px-3 pb-2">
					{active.map((c) => {
						const times = childTimes(c, now);
						return (
							<li key={c.id}>
								<button type="button" data-testid="subagent-row" onClick={() => setOpenId(c.id)} className="flex min-h-11 w-full items-center gap-2 rounded-md border border-border bg-card px-3 text-left text-sm hover:bg-accent">
									<Bot aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
									<span className="min-w-0 flex-1 truncate">{c.title ?? c.agent ?? "Sub-agent"}</span>
									<span className="shrink-0 text-xs text-muted-foreground">{stateLabel(c)}</span>
									{times && <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{times.turn ? `turn ${times.turn} · total ${times.total}` : times.total}</span>}
								</button>
							</li>
						);
					})}
				</ul>
			)}
			{opened && <SubagentModal api={api} child={opened} onClose={() => setOpenId(null)} />}
		</>
	);
}

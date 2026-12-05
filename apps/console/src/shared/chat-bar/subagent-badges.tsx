"use client";

import { BotIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { SubagentSummary } from "@wolfpack/protocol";
import { elapsedMs, formatChildElapsed, partitionChildren, stateLabel } from "../../core/thread/subagents";
import type { ChildThread } from "../../core/thread/subagents";
import { useSubagentChildren } from "../../systems/thread/model/use-subagent-children";
import type { ThreadApi } from "../../systems/thread/api";
import { SubagentModal } from "../../systems/thread/views/SubagentModal";
import { WorkingShimmer } from "../ui/working-shimmer";
import { cn } from "../ui/cn";

/** How long a finished sub-agent keeps its (static) badge in the bar. */
const BADGE_LINGER_MS = 30_000;

/** One badge per sub-agent: name, a moving indicator while it runs (static otherwise) and its elapsed time. Everything else lives in the opened panel. */
export function SubagentBadgesView({ items, now, onOpen }: { items: readonly ChildThread[]; now: number; onOpen: (child: ChildThread) => void }) {
	const { shown } = partitionChildren(items, now, false, BADGE_LINGER_MS);
	return (
		<>
			{shown.map((c) => {
				const name = c.title || c.agent || "agent";
				return (
					<button
						key={c.id}
						type="button"
						data-testid="subagent-badge"
						data-state={c.state ?? ""}
						aria-label={`${name}, ${stateLabel(c)}`}
						title={name}
						onClick={() => onOpen(c)}
						className="flex shrink-0 items-center gap-1.5 rounded-full border bg-card px-2.5 py-1 font-ui text-xs text-muted-foreground hover:bg-accent max-md:min-h-11"
					>
						{c.state === "running" ? <WorkingShimmer size="inline" color="currentColor" /> : <BotIcon className={cn("size-3 shrink-0", c.state === "failed" && "text-destructive")} />}
						<span className="max-w-28 truncate font-medium text-foreground">{name}</span>
						<span data-testid="subagent-badge-elapsed" className="tabular-nums">{c.startedAt ? formatChildElapsed(elapsedMs(c, now)) : "—"}</span>
					</button>
				);
			})}
		</>
	);
}

/** The bar's sub-agent badges for the attached thread; the elapsed time ticks each second while any is live. A badge opens the child's transcript in the thread system's modal. */
export function SubagentBadges({ api, threadId, busy }: { api: ThreadApi; threadId: string; busy?: boolean }) {
	// Stable per api: a new function each render would restart the poll (and loop) on every render.
	const read = useMemo(() => (api.listChildren ? (id: string) => api.listChildren!(id) : undefined), [api]);
	const { children } = useSubagentChildren(read, threadId, busy, busy ?? false);
	const items = children as readonly (SubagentSummary & ChildThread)[];
	const [now, setNow] = useState(() => Date.now());
	const [opened, setOpened] = useState<SubagentSummary | null>(null);
	const live = items.some((c) => c.state === "running" || c.state === "waiting" || !!c.finishedAt);
	useEffect(() => {
		if (!live) return;
		setNow(Date.now());
		const t = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(t);
	}, [live]);
	return (
		<>
			<SubagentBadgesView items={items} now={now} onOpen={(c) => setOpened(items.find((x) => x.id === c.id) ?? null)} />
			{opened && <SubagentModal api={api} child={opened} onClose={() => setOpened(null)} />}
		</>
	);
}

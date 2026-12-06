"use client";
import { CircleDollarSign, GitBranch } from "lucide-react";
import type { ReactNode } from "react";
import type { WatchState } from "../api";
import { useFrameThreadGit } from "../../../shared/shell/frame-data";
import { useThreadCost, useThreadTurnEnd } from "../hooks";
import { costLabel } from "../model/thread-meta";
import { ProgressRing } from "../../../shared/ui/progress-ring";
import { WorkingShimmer } from "../../../shared/ui/working-shimmer";
import { ConnectionBadge } from "./ConnectionBadge";

/**
 * The thread's status for the standard pane header: wolf, model tier, working or idle, the git row, and the live-follow badge.
 * The git row comes from the frame data seam (`useFrameThreadGit`); it is empty without a worktree.
 * The cost (GET /v1/threads/:id/cost) follows it; both are read again when the turn ends.
 */
export function ThreadStatus({ threadId, wolf, tier, working, hex, wolfHex, state, progress }: { progress?: { done: number; total: number } | undefined; threadId: string; wolf?: string | undefined; tier?: string | undefined; working: boolean; hex: string; /** The wolf's colour: the working shimmer uses it, not the thread accent. */ wolfHex?: string | undefined; state: WatchState }): ReactNode {
	const git = useFrameThreadGit(threadId);
	const cost = useThreadCost(threadId).data ?? null;
	useThreadTurnEnd(threadId, working);
	return (
		<span data-testid="thread-status" className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
			<ProgressRing done={progress?.done ?? 0} total={progress?.total ?? 0} size={10}>
				<span data-testid="wolf-dot" title={wolf} className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: hex }} />
			</ProgressRing>
			{wolf && <span className="truncate">{wolf}</span>}
			{tier && <span data-testid="thread-model">{tier}</span>}
			<span data-testid="thread-working"><WorkingShimmer size="inline" color={wolfHex ?? hex} working={working} label={working ? "working" : "idle"} /></span>
			{git && (
				<span data-testid="thread-git" title={git.label} className="flex min-w-0 items-center gap-1">
					<GitBranch aria-hidden="true" className="size-3.5 shrink-0" />
					<span className="truncate">{git.label}</span>
				</span>
			)}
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

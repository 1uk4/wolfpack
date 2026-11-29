"use client";

import Link from "next/link";
import { ArrowUpRight, GitBranch, Home, TriangleAlert } from "lucide-react";
import { WorkIdChip } from "@/components/work/work-id-chip";
import { threadHref, type HandoffResult } from "@/src/core";

/** Home transcript: a settled `thread_open` handoff as a card (feature, thread, time, Open). */
export function HandoffCard({ wolf, handoff, at }: { wolf: string; handoff: HandoffResult; at?: number }) {
	return (
		<div data-testid="handoff-card" className="my-1 flex w-full min-w-0 max-w-2xl flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border bg-card p-3 text-sm">
			<div className="flex min-w-0 flex-1 basis-48 flex-col gap-1">
				<div className="flex items-center gap-2 text-xs text-muted-foreground">
					<span className="font-medium uppercase tracking-wide">{handoff.created ? "Handed off" : "Handed off again"}</span>
					{at !== undefined && (
						<time dateTime={new Date(at).toISOString()} className="shrink-0 opacity-70">
							{new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
						</time>
					)}
				</div>
				<div className="flex min-w-0 items-center gap-2">
					<WorkIdChip id={handoff.workId} />
				</div>
				<div className="flex min-w-0 items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
					<GitBranch className="size-3 shrink-0" aria-hidden />
					<span className="min-w-0 truncate" title={`thread ${handoff.threadId}${handoff.branch ? ` · ${handoff.branch}` : ""}`}>
						thread {handoff.threadId}
						{handoff.branch ? ` · ${handoff.branch}` : ""}
					</span>
				</div>
				{!handoff.pointerAccepted && (
					<div data-testid="handoff-card-warning" className="flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-400">
						<TriangleAlert className="size-3.5 shrink-0" aria-hidden />
						Brief not delivered
					</div>
				)}
			</div>
			<Link
				href={threadHref(wolf, handoff.threadId)}
				data-testid="handoff-card-open"
				className="inline-flex min-h-11 min-w-11 select-none items-center justify-center gap-1.5 rounded-lg border px-3 text-sm font-medium hover:bg-accent md:min-h-9"
			>
				Open
				<ArrowUpRight className="size-4" aria-hidden />
			</Link>
		</div>
	);
}

/** Feature thread header: back to the home thread that handed it off. */
export function FromHomeLink({ wolf, openerThreadId }: { wolf: string; openerThreadId?: string }) {
	if (!openerThreadId) return null;
	return (
		<Link
			href={threadHref(wolf, openerThreadId)}
			data-testid="from-home-link"
			className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-lg px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
		>
			<Home className="size-4" aria-hidden />
			<span className="max-sm:sr-only">From home</span>
		</Link>
	);
}

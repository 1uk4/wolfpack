"use client";
import { useState, type ReactNode } from "react";
import { ArrowRight, ArrowUpRight, ChevronRight } from "lucide-react";
import { hashRoute } from "../../../../shared/manifest";
import { useFeatureThread } from "../../hooks";
import { MessageResponse } from "../../../../shared/ui/message";
import { cn } from "../../../../shared/ui/cn";
import { WorkIdChip } from "../../../../shared/ui/work-id-chip";
import type { ThreadMessageOrigin } from "../../model/thread-message";

const firstLine = (s: string): string => s.split("\n").map((l) => l.trim().replace(/^#+\s*/, "")).find((l) => l.length > 0) ?? "";

/** A thread-to-thread message (feature thread to home, or home to a feature thread), collapsed to one header line. */
export function ThreadMessage({ origin }: { origin: ThreadMessageOrigin }): ReactNode {
	const [open, setOpen] = useState(false);
	const toHome = origin.to === "home";
	const featureId = toHome ? origin.from : origin.to;
	const hasFeature = featureId !== "home";
	const { title, thread } = useFeatureThread(hasFeature ? featureId : null);
	const feature = `Feature thread${title ? ` ${title}` : ""}`;
	return (
		<div data-testid="thread-message" data-open={open} data-direction={toHome ? "to-home" : "to-feature"} className="my-2 w-full border-l-[3px] border-l-primary/70 bg-card py-1 pl-3 pr-4 text-xs">
			<div className="flex flex-wrap items-center gap-x-2">
				<button type="button" data-testid="thread-message-toggle" aria-expanded={open} aria-label={open ? "Collapse" : "Expand"} onClick={() => setOpen((v) => !v)} className="flex min-h-11 min-w-11 shrink-0 items-center justify-center text-muted-foreground md:min-h-6 md:min-w-6">
					<ChevronRight className={cn("size-3 transition-transform", open && "rotate-90")} aria-hidden />
				</button>
				<span data-testid="thread-message-title" className="flex min-w-0 items-center gap-1.5 font-medium uppercase tracking-wide text-primary">
					<span className="truncate">{toHome ? feature : "home"}</span>
					<ArrowRight className="size-3 shrink-0" aria-label="to" />
					<span className="truncate">{toHome ? "home" : feature}</span>
				</span>
				{hasFeature && <WorkIdChip id={featureId} />}
				{thread && (
					<a href={hashRoute("/threads", { id: thread.id })} data-testid="thread-message-open" aria-label="Open thread" title="Open thread" className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1 text-muted-foreground hover:text-foreground md:min-h-6 md:min-w-6">
						<ArrowUpRight className="size-3" aria-hidden />
						<span className="max-sm:sr-only">Open thread</span>
					</a>
				)}
				{!open && <span data-testid="thread-message-summary" className="min-w-0 flex-1 basis-40 truncate text-muted-foreground">{firstLine(origin.body)}</span>}
			</div>
			{open && (
				<div data-testid="thread-message-body" className="mt-1 text-foreground">
					{origin.fallback === "opener-gone" && <p data-testid="thread-message-fallback" className="mb-1 text-muted-foreground">opener thread gone, delivered to home</p>}
					<MessageResponse>{origin.body}</MessageResponse>
				</div>
			)}
		</div>
	);
}

"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRightIcon, ArrowUpRightIcon, ChevronRightIcon } from "lucide-react";
import { MessageResponse } from "@/components/ai-elements/message";
import { SPEAKER } from "@/components/thread/speaker-colors";
import { WorkIdChip, lookupWorkItem } from "@/components/work/work-id-chip";
import { cn } from "@/lib/utils";
import { threadHref, type ThreadMessageOrigin } from "@/src/core";

const firstLine = (s: string): string => s.split("\n").map((l) => l.trim().replace(/^#+\s*/, "")).find((l) => l.length > 0) ?? "";

/**
 * A thread-to-thread message (feature thread → home, or home → feature thread): collapsed to one header line like a
 * sub-agent delivery. The feature thread's title and thread link come from the work lookup the id chips share
 * (fallback: the id, and no link).
 */
export function ThreadMessage({ origin, wolf }: { origin: ThreadMessageOrigin; wolf: string }) {
	const [open, setOpen] = useState(false);
	const toHome = origin.to === "home";
	const featureId = toHome ? origin.from : origin.to;
	const hasFeature = featureId !== "home";
	const [title, setTitle] = useState<string | null>(null);
	const [thread, setThread] = useState<{ wolf: string; id: string } | null>(null);
	useEffect(() => {
		if (!hasFeature) return;
		let live = true;
		void lookupWorkItem(featureId, wolf).then((r) => {
			if (!live || r.kind !== "ok") return;
			setTitle(r.item.title);
			setThread(r.thread);
		});
		return () => {
			live = false;
		};
	}, [featureId, hasFeature, wolf]);
	const feature = `Feature thread ${title ?? featureId}`;
	const from = toHome ? feature : "home";
	const to = toHome ? "home" : feature;
	return (
		<div data-testid="thread-message" data-open={open} data-direction={toHome ? "to-home" : "to-feature"} className={cn("my-2 w-full border-l-[3px] bg-card py-1 pl-3 pr-4 font-ui text-xs", SPEAKER.child.bar)}>
			<div className="flex flex-wrap items-center gap-x-2">
				<button type="button" data-testid="thread-message-toggle" aria-expanded={open} aria-label={open ? "Collapse" : "Expand"} title={open ? "Collapse" : "Expand"} onClick={() => setOpen((v) => !v)} className="flex min-h-11 min-w-11 shrink-0 items-center justify-center text-muted-foreground md:min-h-6 md:min-w-6">
					<ChevronRightIcon className={cn("size-3 transition-transform", open && "rotate-90")} aria-hidden />
				</button>
				<span data-testid="thread-message-title" className={cn("flex min-w-0 items-center gap-1.5 font-medium uppercase tracking-wide", SPEAKER.child.text)}>
					<span className="truncate">{from}</span>
					<ArrowRightIcon className="size-3 shrink-0" aria-label="to" />
					<span className="truncate">{to}</span>
				</span>
				{hasFeature && <WorkIdChip id={featureId} />}
				{thread && (
					<Link href={threadHref(thread.wolf, thread.id)} data-testid="thread-message-open" aria-label="Open thread" title="Open thread" className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1 text-muted-foreground hover:text-foreground md:min-h-6 md:min-w-6">
						<ArrowUpRightIcon className="size-3" aria-hidden />
						<span className="max-sm:sr-only">Open thread</span>
					</Link>
				)}
				{!open && <span data-testid="thread-message-summary" className="min-w-0 flex-1 basis-40 truncate font-prose text-muted-foreground">{firstLine(origin.body)}</span>}
			</div>
			{open && (
				<div data-testid="thread-message-body" className="mt-1 text-foreground">
					{origin.fallback === "opener-gone" && <p data-testid="thread-message-fallback" className="mb-1 text-muted-foreground">opener thread gone, delivered to home</p>}
					<div className="wp-prose">
						<MessageResponse>{origin.body}</MessageResponse>
					</div>
				</div>
			)}
		</div>
	);
}

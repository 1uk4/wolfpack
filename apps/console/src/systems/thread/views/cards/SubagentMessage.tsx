"use client";
import { useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { MessageResponse } from "../../../../shared/ui/message";
import { cn } from "../../../../shared/ui/cn";
import { EVENT_LABEL, resolveChild, type ChildThread, type SubagentEvent, type SubagentOrigin } from "../../model/subagent-message";

const ACCENT: Record<SubagentEvent, string> = {
	result: "border-l-primary/70",
	question: "border-l-primary/70",
	merge: "border-l-primary/70",
	warning: "border-l-muted-foreground/70",
	error: "border-l-destructive/70 bg-destructive/5",
};
const LABEL: Record<SubagentEvent, string> = { result: "text-primary", question: "text-primary", merge: "text-primary", warning: "text-muted-foreground", error: "text-destructive" };

/** A sub-agent's delivery to this thread: collapsed to one line, the title opens the child when the page can. */
export function SubagentMessage({ origin, children = [], onOpenChild }: { origin: SubagentOrigin; children?: readonly ChildThread[]; onOpenChild?: ((id: string) => void) | undefined }): ReactNode {
	const [open, setOpen] = useState(false);
	const child = resolveChild(origin, children);
	const agent = child?.agent ?? "sub-agent";
	const title = origin.name ? `${agent} · ${origin.name}` : agent;
	const status = origin.duration ? `${EVENT_LABEL[origin.event]} in ${origin.duration}` : EVENT_LABEL[origin.event];
	return (
		<div data-testid="subagent-message" data-event={origin.event} data-open={open} className={cn("my-2 w-full border-l-[3px] bg-card py-1 pl-3 pr-4 text-xs", ACCENT[origin.event])}>
			<div className="flex items-center gap-2">
				<button type="button" data-testid="subagent-message-toggle" aria-expanded={open} aria-label={open ? "Collapse" : "Expand"} onClick={() => setOpen((v) => !v)} className="flex min-h-11 min-w-11 shrink-0 items-center justify-center text-muted-foreground md:min-h-6 md:min-w-6">
					<ChevronRight className={cn("size-3 transition-transform", open && "rotate-90")} aria-hidden />
				</button>
				{child && onOpenChild ? (
					<button type="button" data-testid="subagent-message-title" onClick={() => onOpenChild(child.id)} className="min-h-11 font-medium uppercase tracking-wide hover:underline md:min-h-6">{title}</button>
				) : (
					<span data-testid="subagent-message-title" className="font-medium uppercase tracking-wide">{title}</span>
				)}
				<span data-testid="subagent-message-status" className={cn("shrink-0", LABEL[origin.event])}>{status}</span>
				{!open && <span data-testid="subagent-message-summary" className="min-w-0 flex-1 truncate text-muted-foreground">{origin.summary}</span>}
			</div>
			{open && (
				<div data-testid="subagent-message-body" className="mt-1 text-foreground">
					<MessageResponse>{origin.body}</MessageResponse>
				</div>
			)}
		</div>
	);
}

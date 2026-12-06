"use client";
// The pinned "Needs you" row in the Threads list (sidebar and Threads page): one count row that opens the Work needs-you list (decision 0118).
// Hidden when nothing waits. Notifications are in needs-you-notify.tsx.
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { useFrameNeedsYou } from "./frame-data";
import { useSystems } from "./systems-context";

export function NeedsYouSection(): ReactNode {
	const { systems, hidden } = useSystems();
	const { load } = useFrameNeedsYou();
	const data = load.status === "ready" ? load.data : null;
	if (!data || data.items.length === 0) return null;
	const work = systems.find((x) => x.id === "work");
	const link = work && (work.required || !hidden.includes("work")) ? (work.links["approvals"] as (() => string) | undefined) : undefined;
	const href = link ? link() : "#/work?tab=approvals";
	return (
		<a href={href} data-testid="needs-you-section" aria-label="Needs you" className="mb-2 flex min-h-11 items-center gap-2 rounded-xl border border-border/60 px-3 text-xs uppercase tracking-widest text-muted-foreground/70">
			<span className="flex-1">Needs you</span>
			<span data-testid="needs-you-count" className="rounded-full bg-primary px-1.5 text-xs font-medium text-primary-foreground">{data.counts.total}</span>
			<ChevronRight className="size-4" aria-hidden="true" />
		</a>
	);
}

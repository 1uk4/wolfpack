"use client";
// TH-01.13: the header items between the title and the menu: the "From home" link (a home thread handed this feature thread off) and the turn timer.
import { useEffect, useState } from "react";
import { Pin } from "lucide-react";
import type { ReactNode } from "react";
import { hashRoute } from "../../../shared/manifest";
import { formatElapsed } from "../model/children";
import type { ThreadPageCtx } from "./extension-points";

/** Link back to the home thread that opened this one. Nothing when the thread was not handed off. */
export function FromHome({ ctx }: { ctx: ThreadPageCtx }): ReactNode {
	const from = ctx.snapshot.thread?.openerThreadId;
	if (!from) return null;
	return <a href={hashRoute("/threads", { id: from })} className="flex min-h-11 shrink-0 items-center rounded-md px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground">From home</a>;
}

/** Hides or shows the pinned task chip of the bound work item. Nothing without a bound task. */
export function TaskPinToggle({ ctx }: { ctx: ThreadPageCtx }): ReactNode {
	if (!ctx.boundTask || !ctx.setTaskHidden) return null;
	const shown = !ctx.taskHidden;
	return (
		<button type="button" aria-label="Show the bound task" aria-pressed={shown} onClick={() => ctx.setTaskHidden!(shown)} className="flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground aria-pressed:bg-muted">
			<Pin className="size-5" aria-hidden="true" />
		</button>
	);
}

/** Live elapsed time of the running turn, from the server's start. Nothing while idle or when the server sends no start. */
export function TurnTimer({ ctx }: { ctx: ThreadPageCtx }): ReactNode {
	const iso = ctx.snapshot.thread?.turnStartedAt;
	const running = ctx.snapshot.status === "streaming" || ctx.snapshot.status === "submitted";
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!running || !iso) return;
		setNow(Date.now());
		const t = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(t);
	}, [running, iso]);
	const start = iso ? Date.parse(iso) : NaN;
	if (!running || Number.isNaN(start)) return null;
	return <span data-testid="turn-timer" title="Time the current turn has been running" className="shrink-0 text-xs tabular-nums text-muted-foreground">{formatElapsed(now - start)}</span>;
}

"use client";
// TH-02.1/.5: the header's second row (28px): repo-less `base → branch` chips, a worktree badge, ±changed, ↑ahead, ↓behind.
// Renders nothing for a thread without a git workspace or while the read loads or fails. Data: the thread system's useThreadGit.
import { GitBranch } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { pushEscLayer } from "../../../shared/ui/dismiss";
import { useThreadGit } from "../hooks";
import { middleTruncate } from "../model/git-label";
import { GitPopover } from "./GitPopover";
import type { ThreadPageCtx } from "./extension-points";

export function ThreadGitRow({ ctx }: { ctx: ThreadPageCtx }): ReactNode {
	const q = useThreadGit(ctx.id);
	const [open, setOpen] = useState(false);
	const root = useRef<HTMLDivElement | null>(null);
	useEffect(() => {
		if (!open) return;
		const onDown = (e: Event) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
		document.addEventListener("pointerdown", onDown);
		const pop = pushEscLayer(() => setOpen(false));
		return () => { document.removeEventListener("pointerdown", onDown); pop(); };
	}, [open]);
	const g = q.data;
	if (!g || !("branch" in g)) return null;
	const title = ctx.snapshot?.thread?.title ?? g.branch;
	return (
		<div ref={root} data-testid="thread-git-row" className="relative flex h-7 shrink-0 items-center border-b border-border/60 px-3">
			<button type="button" data-testid="thread-git-button" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(!open)} className="flex min-w-0 max-w-full items-center gap-1.5 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-muted">
				<GitBranch className="size-3 shrink-0" aria-hidden="true" />
				<span className="flex min-w-0 items-center overflow-hidden whitespace-pre font-mono">
					{g.base && <><span title={g.base} className="min-w-0 shrink truncate rounded border border-border px-1">{middleTruncate(g.base)}</span><span aria-hidden="true" className="shrink-0">{" → "}</span></>}
					<span title={g.branch} className="min-w-0 truncate rounded border border-border bg-muted/40 px-1 text-foreground">{middleTruncate(g.branch)}</span>
				</span>
				{g.base && <span className="shrink-0 rounded border border-border px-1 text-[10px] uppercase tracking-wide">worktree</span>}
				{g.changed > 0 && <span title="uncommitted files" className="shrink-0 tabular-nums">±{g.changed}</span>}
				{g.ahead > 0 && <span title="ahead of base" className="shrink-0 tabular-nums">↑{g.ahead}</span>}
				{g.behind > 0 && <span title="behind base" className="shrink-0 tabular-nums">↓{g.behind}</span>}
			</button>
			{open && <GitPopover git={g} title={title} />}
		</div>
	);
}

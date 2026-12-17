"use client";
import { ChevronDown, ChevronRight, Folder } from "lucide-react";
import { useState, type ReactNode } from "react";
import { testRatio, type ScopeNode } from "./model";

export function relativeDay(ms: number | undefined, now = Date.now()): string {
	if (!ms) return "";
	const d = Math.floor((now - ms) / 86_400_000);
	return d <= 0 ? "today" : d === 1 ? "yesterday" : `${d}d ago`;
}

function Row({ node, depth, total }: { node: ScopeNode; depth: number; total: number }): ReactNode {
	const [open, setOpen] = useState(false);
	const can = node.children.length > 0;
	const ratio = testRatio(node);
	return (
		<li>
			<div className="flex min-h-11 items-center gap-2 px-2 text-sm" style={{ paddingLeft: 8 + depth * 16 }}>
				<button type="button" aria-label={open ? `Collapse ${node.name}` : `Expand ${node.name}`} aria-expanded={can ? open : undefined} disabled={!can} onClick={() => setOpen(!open)} className="inline-flex min-h-11 min-w-8 items-center justify-center disabled:opacity-30">
					{open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
				</button>
				<Folder className="size-4 shrink-0 text-muted-foreground" />
				<span className="min-w-0 flex-1 truncate">{node.name}</span>
				{node.flags.map((f) => <span key={f} className="rounded border border-neutral-500/30 px-1 text-xs text-muted-foreground">{f}</span>)}
				<span className="hidden w-20 text-right text-xs text-muted-foreground sm:block">{node.files.toLocaleString()} files</span>
				<span className="w-20 text-right text-xs">{node.lines.toLocaleString()}</span>
				<span className="hidden w-24 text-right text-xs text-muted-foreground sm:block">{ratio === null ? "" : `test ${Math.round(ratio * 100)}%`}</span>
				<span className="hidden w-20 text-right text-xs text-muted-foreground md:block">{relativeDay(node.lastChange)}</span>
			</div>
			{open && can ? <ul>{node.children.map((c) => <Row key={c.path} node={c} depth={depth + 1} total={total} />)}</ul> : null}
		</li>
	);
}

/** Directory tree annotated with files, lines, test share, last change and health flags (worktree nodes). */
export function AnnotatedTree({ root }: { root: ScopeNode }): ReactNode {
	return (
		<ul aria-label="Directory tree" className="w-full divide-y divide-neutral-500/10">
			<Row node={root} depth={0} total={root.lines} />
		</ul>
	);
}

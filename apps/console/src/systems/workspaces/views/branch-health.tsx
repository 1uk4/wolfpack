"use client";
import type { ReactNode } from "react";

interface Health { name: string; branch: string; stats?: { ahead: number; behind: number }; health?: { merged?: boolean; stale?: boolean; dirty?: boolean }; safeToDelete?: boolean; children?: Health[] }
const FLAGS = [["merged", "merged"], ["stale", "stale"], ["dirty", "dirty"]] as const;

function Row({ n, depth, onClean }: { n: Health; depth: number; onClean?: ((path: string) => void) | undefined }): ReactNode {
	return (
		<>
			<li style={{ paddingLeft: 12 + depth * 16 }} className="flex min-h-11 flex-wrap items-center gap-2 border-b border-neutral-500/15 pr-3 text-sm">
				<span className="min-w-0 truncate font-mono text-xs" title={n.branch}>{n.branch}</span>
				{n.stats && (n.stats.ahead > 0 || n.stats.behind > 0) ? <span className="text-xs text-muted-foreground">↑{n.stats.ahead} ↓{n.stats.behind}</span> : null}
				{FLAGS.filter(([k]) => n.health?.[k]).map(([k, l]) => <span key={k} className="rounded border px-1.5 text-[11px] text-muted-foreground">{l}</span>)}
				{n.safeToDelete ? <span className="rounded border border-emerald-500/40 px-1.5 text-[11px] text-emerald-700 dark:text-emerald-300">safe to delete</span> : null}
				{n.safeToDelete && onClean ? <button type="button" onClick={() => onClean(n.branch)} className="ml-auto min-h-11 rounded-md border px-3 text-xs md:min-h-8">Clean up…</button> : null}
			</li>
			{(n.children ?? []).map((c, i) => <Row key={`${c.branch}\u0000${c.name}\u0000${i}`} n={c} depth={depth + 1} onClean={onClean} />)}
		</>
	);
}

/** Branch tree with its health flags (merged, stale, dirty, safe to delete); the annotated tree of the scope component replaces it. */
export function BranchHealth({ tree, onClean }: { tree: Record<string, unknown>; onClean?: (branch: string) => void }): ReactNode {
	return <ul aria-label="Branches"><Row n={tree as unknown as Health} depth={0} onClean={onClean} /></ul>;
}

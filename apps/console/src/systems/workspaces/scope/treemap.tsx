"use client";
import { ChevronUp } from "lucide-react";
import { useState, type ReactNode } from "react";
import { layoutTreemap } from "./layout";
import { findNode, testRatio, type ScopeNode } from "./model";

/** Treemap of the children of a directory: area = lines (or files); click a directory to drill in. */
export function Treemap({ root, onOpenDir }: { root: ScopeNode; onOpenDir?: (n: ScopeNode) => void }): ReactNode {
	const [by, setBy] = useState<"lines" | "files">("lines");
	const [trail, setTrail] = useState<string[]>([]);
	const cur = (trail.length ? findNode(root, trail[trail.length - 1]!) : undefined) ?? root;
	const rects = layoutTreemap(cur.children, (n) => n[by], 100, 100);
	const btn = "inline-flex min-h-11 items-center rounded-md border border-neutral-500/30 px-3 text-sm hover:bg-neutral-500/10";
	return (
		<div className="flex w-full min-w-0 flex-col gap-2">
			<div className="flex flex-wrap items-center gap-2">
				{trail.length ? <button type="button" aria-label="Up one level" className={btn} onClick={() => setTrail(trail.slice(0, -1))}><ChevronUp className="size-4" /></button> : null}
				<span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{cur.name} · area = {by}</span>
				{(["lines", "files"] as const).map((k) => <button key={k} type="button" aria-pressed={by === k} className={`${btn} ${by === k ? "bg-neutral-500/15" : ""}`} onClick={() => setBy(k)}>{k === "lines" ? "Lines" : "Files"}</button>)}
			</div>
			<div className="relative h-[60dvh] min-h-72 w-full overflow-hidden rounded-md border border-neutral-500/20" role="group" aria-label="Treemap">
				{rects.length === 0 ? <p className="p-4 text-sm text-muted-foreground">Nothing to show</p> : null}
				{rects.map(({ item, x, y, w, h }) => {
					const ratio = testRatio(item);
					return (
						<button key={item.path} type="button" data-cell={item.name} onClick={() => { if (item.children.length) { setTrail([...trail, item.path]); onOpenDir?.(item); } }}
							className="absolute overflow-hidden border border-background bg-primary/10 p-1 text-left text-xs hover:bg-primary/20"
							style={{ left: `${x}%`, top: `${y}%`, width: `${w}%`, height: `${h}%`, opacity: ratio === null ? 1 : 0.75 + Math.min(ratio, 1) * 0.25 }}>
							<span className="block truncate">{item.name}</span>
							<span className="block truncate text-muted-foreground">{item[by].toLocaleString()}</span>
						</button>
					);
				})}
			</div>
		</div>
	);
}

"use client";
import type { ReactNode } from "react";
import { AppWindow, CheckSquare, GitBranch, ListChecks, Pin as PinIcon, X } from "lucide-react";
import { checklistProgress } from "@wolfpack/protocol/objects";
import type { Pin } from "../model/pins";
import { setExpanded, unpin, useExpanded, useThreadPins, type StoredPin } from "../model/pin-store";
import { useIsWide } from "../../../shared/ui/use-media";
import { cn } from "../../../shared/ui/cn";
import { hitArea } from "../../../shared/ui/hit-area";

/** The id the bound-task chip is hidden under (the reserved `pin` objectId). */
export const TASK_PIN_ID = "task";

function summary(p: Pin): { icon: ReactNode; label: string } {
	const icon = "size-4 shrink-0 text-muted-foreground";
	switch (p.type) {
		case "checklist": {
			const { done, total } = checklistProgress(p.data);
			return { icon: <ListChecks aria-hidden="true" className={icon} />, label: `${p.data.title ?? "Checklist"} ${done}/${total}` };
		}
		case "decision":
			return { icon: <CheckSquare aria-hidden="true" className={icon} />, label: `${p.data.title ?? "Decision"}: ${p.data.options.find((o) => o.id === p.data.chosen)?.label ?? p.data.chosen}` };
		case "graph": {
			const done = p.data.nodes.filter((n) => n.status === "done").length;
			return { icon: <GitBranch aria-hidden="true" className={icon} />, label: `${p.data.title ?? "Graph"} ${done}/${p.data.nodes.length}` };
		}
		case "view":
			return { icon: <AppWindow aria-hidden="true" className={icon} />, label: p.data.title ?? p.data.id };
	}
}

function Detail({ pin }: { pin: Pin }): ReactNode {
	switch (pin.type) {
		case "checklist":
			return <ul className="flex flex-col gap-1">{pin.data.items.map((i) => <li key={i.id} className="text-xs"><span className="text-muted-foreground">[{i.state}]</span> {i.label}{i.note ? <span className="text-muted-foreground"> · {i.note}</span> : null}</li>)}</ul>;
		case "decision":
			return <p className="text-xs">{pin.data.rationale}</p>;
		case "graph":
			return <ul className="flex flex-col gap-1">{pin.data.nodes.map((n) => <li key={n.id} className="text-xs"><span className="text-muted-foreground">[{n.status}]</span> {n.label}</li>)}</ul>;
		case "view":
			return null;
	}
}

const INLINE = new Set(["checklist", "decision", "graph", "task"]);
const key = (p: { kind: string; id: string }) => `${p.kind}:${p.id}`;

/**
 * Every stored pin of the thread as a chip (kind icon, title, x). Checklist, decision, graph and the bound-task chip expand inline
 * (a bottom sheet on a phone), one at a time, the expansion kept in the store. A work or kb chip opens the item. The task chip expands
 * its feature panel when the task model is ready (`taskPanel`), else opens the bound item. Ported from components/thread/pinned-strip.tsx.
 */
export function PinnedStrip({ threadId, objects, taskLabel, taskPanel, onOpenWork, onOpenView, onDismissTask }: { threadId: string; objects: readonly Pin[]; taskLabel?: string | undefined; taskPanel?: ReactNode; onOpenWork?: ((id: string) => void) | undefined; onOpenView?: ((kind: string, id: string) => void) | undefined; onDismissTask?: (() => void) | undefined }): ReactNode {
	const pins = useThreadPins(threadId);
	const expanded = useExpanded(threadId);
	const wide = useIsWide();
	if (pins.length === 0) return null;
	const objectOf = (p: StoredPin) => objects.find((o) => o.type === p.kind && o.objectId === p.id);
	const labelOf = (p: StoredPin): { icon: ReactNode; label: string } => {
		if (p.kind === "task") return { icon: <PinIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />, label: taskLabel ?? p.title ?? p.id };
		const o = objectOf(p);
		if (o) return summary(o);
		const icon = <AppWindow aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />;
		return { icon, label: p.title ?? p.id };
	};
	const open = pins.find((p) => key(p) === expanded && INLINE.has(p.kind));
	const openObject = open && open.kind !== "task" ? objectOf(open) : undefined;
	const body = openObject ? <Detail pin={openObject} /> : open?.kind === "task" ? taskPanel : null;
	const click = (p: StoredPin) => {
		if (p.kind === "task" && !taskPanel) { if (p.title) onOpenWork?.(p.title); return; }
		if (INLINE.has(p.kind)) return setExpanded(threadId, key(p) === expanded ? null : p);
		onOpenView?.(p.kind, p.id);
	};
	const dismiss = (p: StoredPin) => { if (p.kind === "task") onDismissTask?.(); else unpin(threadId, p); };
	return (
		<div className="mx-auto w-full max-w-3xl px-3 py-1">
			<ul data-testid="pinned-strip" aria-label="Pinned" className={cn("pointer-events-auto flex items-center gap-1.5", wide ? "flex-wrap" : "overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden")}>
				{pins.map((p) => {
					const { icon, label } = labelOf(p);
					return (
						<li key={key(p)} data-testid="pin-chip" data-expanded={key(p) === expanded} className="flex max-w-[70%] shrink-0 items-center rounded-md border border-border bg-card text-sm">
							<button type="button" aria-expanded={INLINE.has(p.kind) ? key(p) === expanded : undefined} onClick={() => click(p)} className="flex min-h-11 min-w-0 items-center gap-1.5 pl-2.5 pr-1 text-left">
								{icon}
								<span className="min-w-0 max-w-40 truncate">{label}</span>
							</button>
							<button type="button" aria-label={`Hide ${label}`} onClick={() => dismiss(p)} className={cn("mr-1.5 inline-flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-accent before:-inset-2.5", hitArea)}>
								<X aria-hidden="true" className="size-3.5" />
							</button>
						</li>
					);
				})}
			</ul>
			{open && body && wide && <div data-testid="pinned-expanded" role="region" aria-label={open.title ?? open.kind} className="pointer-events-auto mt-1 max-h-[calc(var(--dvh)*0.3)] overflow-y-auto rounded-md border border-border bg-card px-3 py-2">{body}</div>}
			{open && body && !wide && (
				<div data-testid="pinned-sheet" role="dialog" aria-label={open.title ?? open.kind} className="pointer-events-auto fixed inset-x-0 bottom-0 z-50 flex max-h-vp-80 flex-col rounded-t-xl border-t border-border bg-card text-card-foreground">
					<div className="flex shrink-0 items-center justify-between border-b border-border px-3 py-2 text-sm font-medium">
						<span className="truncate">{open.title ?? open.kind}</span>
						<button type="button" aria-label="Close" onClick={() => setExpanded(threadId, null)} className="inline-flex size-11 items-center justify-center rounded-md hover:bg-accent"><X className="size-4" aria-hidden="true" /></button>
					</div>
					<div className="min-h-0 overflow-y-auto overscroll-contain p-3">{body}</div>
				</div>
			)}
		</div>
	);
}

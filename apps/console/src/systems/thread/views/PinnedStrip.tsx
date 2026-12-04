"use client";
import { useState } from "react";
import type { ReactNode } from "react";
import { AppWindow, CheckSquare, GitBranch, ListChecks, Pin as PinIcon, X } from "lucide-react";
import { checklistProgress } from "@wolfpack/protocol/objects";
import type { Pin } from "../model/pins";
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

/**
 * The pinned chips above the transcript: one per pinned object, plus the bound-task chip. A normal flow element, capped at 40% of the height.
 * A chip expands to its detail (one at a time). Each chip has a Hide button only when `onDismiss` is given: with none, the strip is read only.
 */
export function PinnedStrip({ pins, taskId, onDismiss }: { pins: readonly Pin[]; taskId?: string | undefined; onDismiss?: ((id: string) => void) | undefined }): ReactNode {
	const [expanded, setExpanded] = useState<string | null>(null);
	if (pins.length === 0 && !taskId) return null;
	const chip = (id: string, icon: ReactNode, label: string, detail: ReactNode) => (
		<li key={id} data-testid="pin-chip" className="rounded-md border border-border bg-card text-sm">
			<div className="flex items-center">
				<button type="button" aria-expanded={detail ? expanded === id : undefined} onClick={() => setExpanded(expanded === id ? null : id)} className="flex min-h-11 min-w-0 flex-1 items-center gap-2 px-3 text-left">
					{icon}
					<span className="min-w-0 flex-1 truncate">{label}</span>
				</button>
				{onDismiss && (
					<button type="button" aria-label={`Hide ${label}`} onClick={() => { if (expanded === id) setExpanded(null); onDismiss(id); }} className={cn("inline-flex min-h-11 min-w-11 items-center justify-center rounded-md hover:bg-accent", hitArea)}>
						<X aria-hidden="true" className="size-4" />
					</button>
				)}
			</div>
			{detail && expanded === id && <div className="border-t border-border px-3 py-2">{detail}</div>}
		</li>
	);
	return (
		<ul data-testid="pinned-strip" aria-label="Pinned" className="mx-auto flex max-h-[calc(var(--dvh)*0.4)] w-full max-w-3xl flex-col gap-1 overflow-y-auto px-3 py-2">
			{taskId && chip(TASK_PIN_ID, <PinIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />, taskId, null)}
			{pins.map((p) => { const s = summary(p); return chip(p.objectId, s.icon, s.label, <Detail pin={p} />); })}
		</ul>
	);
}

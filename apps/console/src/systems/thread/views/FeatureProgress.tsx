"use client";
// The pinned feature graph (TH-03): folded to one line "Feature · n/m done" by default; open, the feature's plan graph with the bound task lit.
// Live from the Work API through useFeatureRecords. Ported from components/thread/feature-progress.tsx (provenance c).
import { useId, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronRight, Link2, Maximize2 } from "lucide-react";
import { useFeatureRecords } from "../hooks";
import { featureGraphOf, featureStrip, type FeatureModel } from "../model/feature-progress";
import { hashRoute } from "../../../shared/manifest";
import { cn } from "../../../shared/ui/cn";
import { hitArea } from "../../../shared/ui/hit-area";
import { OverlayHeader, OverlayShell } from "./OverlayShell";
import { PlanGraph } from "./PlanGraph";
import type { ThreadMount } from "./extension-points";

const KEY = "wp.feature-progress.open.v1";
const readOpen = (id: string): boolean => {
	try { return (JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, boolean>)[id] === true; } catch { return false; }
};
const writeOpen = (id: string, open: boolean): void => {
	try { localStorage.setItem(KEY, JSON.stringify({ ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, boolean>), [id]: open })); } catch { /* memory only */ }
};

const openTask = (id: string): void => { window.location.hash = hashRoute("/work", { id }); };

/** The body of the open strip: the graph, a full-screen button and the modal. */
export function FeatureProgressPanel({ model }: { model: FeatureModel }): ReactNode {
	const titleId = `${useId()}-full`;
	const [full, setFull] = useState(false);
	const pick = (id: string) => { setFull(false); openTask(id); };
	return (
		<div data-testid="feature-progress" data-feature-id={model.featureId}>
			{model.boundId === null && <span data-testid="feature-progress-bound-feature" className="mb-2 inline-block rounded bg-yellow-400/20 px-1 text-[11px] font-medium text-yellow-300">bound to the feature</span>}
			<div role="region" aria-label={`${model.title} graph`} className="max-h-vp-40 min-h-0 overflow-hidden">
				{model.graph.nodes.length > 0 ? (
					<PlanGraph draggable collapseDone orderByStatus graph={model.graph} highlightId={model.boundId} label={`Task graph: ${model.title}`} onNodeClick={pick}
						toolbar={<button type="button" data-testid="feature-progress-fullscreen" aria-label="Full screen" title="Full screen" onClick={() => setFull(true)} className="inline-flex size-6 max-md:size-11 items-center justify-center rounded-md border bg-card/90 text-muted-foreground hover:text-foreground"><Maximize2 className="size-3.5" aria-hidden /></button>} />
				) : <p data-testid="feature-progress-empty" className="text-xs text-muted-foreground">No tasks yet.</p>}
			</div>
			{full && createPortal(
				<OverlayShell labelledBy={titleId} testId="feature-progress-modal" closeTestId="feature-progress-modal-close" onClose={() => setFull(false)}
					header={(close) => <OverlayHeader className="flex items-center gap-2 pb-3"><h2 id={titleId} className="min-w-0 flex-1 truncate text-sm font-medium">{featureStrip(model)}</h2>{close}</OverlayHeader>}>
					<div className="relative min-h-0 flex-1 overflow-hidden rounded-xl border" data-testid="feature-progress-modal-body">
						<PlanGraph draggable collapseDone orderByStatus fill graph={model.graph} highlightId={model.boundId} label={`Task graph: ${model.title}`} onNodeClick={pick} />
					</div>
				</OverlayShell>,
				document.body,
			)}
		</div>
	);
}

/** Strip mount: nothing when the thread is bound to nothing or the item has no feature. */
export const FeatureProgress: ThreadMount = ({ ctx }) => {
	const thread = ctx.snapshot.thread as { boundItem?: string; boundWorkItem?: string } | null;
	const boundId = thread?.boundItem ?? thread?.boundWorkItem;
	const { bound, feature } = useFeatureRecords(boundId, ctx.snapshot.status);
	const [open, setOpen] = useState(() => readOpen(ctx.id));
	// TH-01.17: the feature panel belongs to the task chip, so hiding the chip hides it too.
	const model = bound && !ctx.taskHidden ? featureGraphOf(bound, feature ?? null) : null;
	if (!model) return null;
	const toggle = () => { writeOpen(ctx.id, !open); setOpen(!open); };
	const Chevron = open ? ChevronDown : ChevronRight;
	return (
		<div className="mx-auto w-full max-w-3xl px-3 py-1" data-testid="feature-strip">
			<div className="flex items-center gap-1.5 rounded-md border border-border bg-card text-sm">
				<button type="button" data-testid="feature-strip-toggle" aria-expanded={open} onClick={toggle} className="flex min-h-11 min-w-0 flex-1 items-center gap-1.5 px-2.5 text-left">
					<Chevron aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
					<span className="min-w-0 truncate">{featureStrip(model)}</span>
				</button>
				{/* Gap: the bind route POST /v1/threads/:id/bind has no op in packages/client yet. */}
				<button type="button" disabled aria-label="Bind this thread to a task (needs POST /v1/threads/:id/bind, not in the client yet)" title="Needs the bind op (POST /v1/threads/:id/bind)" className={cn("mr-1.5 inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-50 max-md:size-11", hitArea)}>
					<Link2 aria-hidden="true" className="size-3.5" />
				</button>
			</div>
			{open && <div className="mt-1 rounded-md border border-border bg-card px-3 py-2"><FeatureProgressPanel model={model} /></div>}
		</div>
	);
};

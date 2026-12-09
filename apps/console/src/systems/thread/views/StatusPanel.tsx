"use client";
// One panel at the top of a thread: a one-line summary (context, feature progress, pin count); open, the context gauge, the feature graph,
// the read-only task list and every pin with an unpin control.. Data comes in as props; the panel reads only the pin store.
import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Frame, Pin as PinIcon, X } from "lucide-react";
import type { ThreadContext } from "@wolfpack/protocol";
import type { FeatureModel } from "../model/feature-progress";
import { statusSummary } from "../model/status-panel";
import { contextView } from "../model/thread-context";
import { unpin, useThreadPins, type StoredPin } from "../model/pin-store";
import type { Pin } from "../model/pins";
import { cn } from "../../../shared/ui/cn";
import { hitArea } from "../../../shared/ui/hit-area";
import { FeatureProgressPanel } from "./FeatureProgress";

export interface StatusPanelProps {
	threadId: string;
	/** Context stats from the page's useThreadContext; null until known. */
	context: ThreadContext | null;
	/** The bound task's feature; null on the home thread (no feature section). */
	feature: FeatureModel | null;
	objects: readonly Pin[];
	taskLabel?: string | undefined;
	onOpenWork?: ((id: string) => void) | undefined;
	onOpenView?: ((kind: string, id: string) => void) | undefined;
	onDismissTask?: (() => void) | undefined;
	/** The thread's git row (base → branch, worktree, ahead); renders nothing without a branch. */
	gitRow?: ReactNode;
	/** Return null instead of the empty summary line. */
	hideWhenEmpty?: boolean;
}

const openKey = (id: string) => `wp.statusPanel.open.${id}`;
const readOpen = (id: string): boolean => { try { return localStorage.getItem(openKey(id)) === "1"; } catch { return false; } };
const writeOpen = (id: string, open: boolean): void => { try { localStorage.setItem(openKey(id), open ? "1" : "0"); } catch { /* memory only */ } };

function pinLabel(p: StoredPin, objects: readonly Pin[], taskLabel: string | undefined): string {
	if (p.kind === "task") return taskLabel ?? p.title ?? p.id;
	const o = objects.find((x) => x.type === p.kind && x.objectId === p.id);
	return (o && "title" in o.data && o.data.title) || p.title || p.id;
}

export function StatusPanel({ threadId, context, feature, objects, taskLabel, onOpenWork, onOpenView, onDismissTask, hideWhenEmpty, gitRow }: StatusPanelProps): ReactNode {
	const pins = useThreadPins(threadId);
	// Own flag (the pin store's expanded slot only accepts refs of existing pins), remembered per thread; collapsed by default.
	const [open, setOpen] = useState(() => readOpen(threadId));
	useEffect(() => { setOpen(readOpen(threadId)); }, [threadId]);
	const toggle = () => { writeOpen(threadId, !open); setOpen(!open); };
	if (hideWhenEmpty && !context && !feature && pins.length === 0) return null;
	const view = context ? contextView(context) : null;
	const Chevron = open ? ChevronDown : ChevronRight;
	const tasks = feature?.graph.nodes ?? [];
	const dismiss = (p: StoredPin) => { if (p.kind === "task") onDismissTask?.(); else unpin(threadId, p); };
	return (
		<div data-testid="status-panel" className="mx-auto w-full max-w-3xl px-3 py-1">
			<div className="rounded-md border border-border bg-card text-sm">
				<button type="button" data-testid="status-panel-toggle" aria-expanded={open} onClick={toggle} className="flex min-h-11 w-full min-w-0 items-center gap-1.5 px-2.5 text-left">
					<Chevron aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
					<span data-testid="status-summary" className="min-w-0 truncate">{statusSummary({ context, feature, pinCount: pins.length })}</span>
				</button>
				{open && (
					<div data-testid="status-panel-body" className="flex max-h-[calc(var(--dvh)*0.6)] md:max-h-[calc(var(--dvh)*0.5)] flex-col gap-3 overflow-y-auto border-t border-border px-3 py-2">
						{gitRow && <section aria-label="Git" data-testid="status-git" className="empty:hidden">{gitRow}</section>}
						<section aria-label="Context">
							{view && context ? (
								<div className="flex flex-col gap-1">
									<div role="meter" aria-label="Context used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={view.percent ?? undefined} className="h-1.5 w-full overflow-hidden rounded bg-muted">
										<div className={cn("h-full", view.warn ? "bg-amber-500" : "bg-primary")} style={{ width: `${Math.min(view.percent ?? 0, 100)}%` }} />
									</div>
									<p className="text-xs text-muted-foreground">{context.compacting ? "Compacting…" : view.label}</p>
								</div>
							) : <p className="text-xs text-muted-foreground">Context unknown.</p>}
						</section>
						{feature && (
							<section aria-label="Feature progress"><FeatureProgressPanel model={feature} /></section>
						)}
						{feature && (
							<section aria-label="Tasks">
								<ul data-testid="status-tasks" className="flex flex-col">
									{tasks.map((n) => (
										<li key={n.id}>
											<button type="button" onClick={() => onOpenWork?.(n.id)} className="flex min-h-11 w-full items-center gap-2 text-left text-xs">
												<span className="shrink-0 text-muted-foreground">[{n.status}]</span>
												<span className="min-w-0 truncate">{n.label}</span>
											</button>
										</li>
									))}
								</ul>
							</section>
						)}
						<section aria-label="Pins">
							{pins.length === 0 ? <p className="text-xs text-muted-foreground">No pins.</p> : (
								<ul data-testid="status-pins" className="flex flex-col">
									{pins.map((p) => {
										const label = pinLabel(p, objects, taskLabel);
										return (
											<li key={`${p.kind}:${p.id}`} data-testid="status-pin" className="flex items-center">
												<button type="button" onClick={() => (p.kind === "task" ? (p.title ? onOpenWork?.(p.title) : undefined) : onOpenView?.(p.kind, p.id))} className="flex min-h-11 min-w-0 flex-1 items-center gap-1.5 text-left text-xs">
													{p.kind === "frame" ? <Frame data-testid="status-pin-frame" aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" /> : <PinIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />}
													<span className="min-w-0 truncate">{label}</span>
												</button>
												<button type="button" aria-label={`Unpin ${label}`} onClick={() => dismiss(p)} className={cn("inline-flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-accent before:-inset-2.5", hitArea)}>
													<X aria-hidden="true" className="size-3.5" />
												</button>
											</li>
										);
									})}
								</ul>
							)}
						</section>
					</div>
				)}
			</div>
		</div>
	);
}

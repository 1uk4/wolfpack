"use client";
import { ArrowLeft, ArrowLeftRight, Maximize2, Minimize2, X } from "lucide-react";
import { useRef, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import type { RouteDef, SystemManifest } from "../manifest";
import { EmptyPage } from "../ui/empty-page";
import { useIsWide } from "../ui/use-media";
import { clampRatio } from "./layout";
import { PaneScope, useLayout, usePane, type PaneController } from "./pane-context";
import { resolvePaneRoute } from "./resolve";

/** The sizing a route asks for in a pane (px bounds), or none. */
function limits(route: string, systems: readonly SystemManifest[]): { min: number; max: number } {
	const r = resolvePaneRoute(route, systems);
	const def: RouteDef | null = r.kind === "route" ? r.route : null;
	return { min: def?.pane?.min ?? 0, max: def?.pane?.max ?? Infinity };
}

/**
 * The first pane's share of `width` after limits: the first pane keeps within its min/max px, the second within its own.
 * Pure, so the divider can be tested without a layout engine. Falls back to the plain ratio clamp when the limits cannot all hold.
 */
export function ratioWithin(ratio: number, width: number, first: { min: number; max: number }, second: { min: number; max: number }): number {
	const base = clampRatio(ratio);
	if (!(width > 0)) return base;
	const lo = Math.max(first.min, width - second.max) / width;
	const hi = Math.min(first.max, width - second.min) / width;
	if (lo > hi) return base;
	return clampRatio(Math.min(hi, Math.max(lo, base)));
}

const iconBtn = "grid min-h-11 min-w-11 place-items-center rounded-md hover:bg-neutral-500/10 disabled:opacity-40";

/** The temporary pane chrome: back, full screen, swap, close, and on a phone the switch to the other pane. Replaced by the real PaneHeader. */
function PaneChrome({ title, count, phone, onSwitch }: { title: string; count: number; phone: boolean; onSwitch: () => void }): ReactNode {
	const pane = usePane();
	if (count < 2 && !pane.canBack) return null;
	return (
		<div role="toolbar" aria-label={`${title} pane`} className="sticky top-0 z-10 flex items-center gap-1 border-b border-neutral-500/20 bg-white px-1 dark:bg-neutral-900">
			<button type="button" aria-label="Back" disabled={!pane.canBack} onClick={pane.back} className={iconBtn}>
				<ArrowLeft className="size-4" />
			</button>
			<span className="min-w-0 flex-1 truncate px-1 text-sm font-medium">{title}</span>
			{count > 1 && phone ? (
				<button type="button" aria-label="Switch pane" onClick={onSwitch} className={iconBtn}>
					<ArrowLeftRight className="size-4" />
				</button>
			) : null}
			{count > 1 && !phone ? (
				<>
					<button type="button" aria-label="Swap panes" onClick={pane.swap} className={iconBtn}>
						<ArrowLeftRight className="size-4" />
					</button>
					<button type="button" aria-label={pane.isFull ? "Show both panes" : "Full screen"} onClick={() => pane.full(!pane.isFull)} className={iconBtn}>
						{pane.isFull ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
					</button>
				</>
			) : null}
			{count > 1 ? (
				<button type="button" aria-label="Close pane" onClick={pane.close} className={iconBtn}>
					<X className="size-4" />
				</button>
			) : null}
		</div>
	);
}

function PaneBody({ systems, pair }: { systems: readonly SystemManifest[]; pair?: ReactNode }): ReactNode {
	const { route } = usePane();
	const found = resolvePaneRoute(route, systems);
	if (found.kind === "route") {
		const View = found.route.view;
		return View ? <View /> : <EmptyPage title={found.route.title} />;
	}
	if (found.kind === "pair") return pair ?? <EmptyPage title="Pair this browser" />;
	if (found.kind === "not-found") return <EmptyPage title="Page not found" note={`Nothing lives at #${found.path}.`} />;
	return <EmptyPage title="Wolfpack Console" note="Pick a section." />;
}

function titleOf(route: string, systems: readonly SystemManifest[]): string {
	const r = resolvePaneRoute(route, systems);
	return r.kind === "route" ? r.route.title : r.kind === "pair" ? "Pair" : "Console";
}

/** A link clicked inside a pane that is a plain hash link goes through the link rule instead of replacing the layout. */
function onLinkClick(e: MouseEvent<HTMLElement>, index: number, ctl: PaneController): void {
	if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
	const a = (e.target as Element | null)?.closest?.("a");
	const href = a?.getAttribute("href") ?? "";
	if (!a || a.getAttribute("target") || !href.startsWith("#/")) return;
	e.preventDefault();
	ctl.link(index, href.slice(1));
}

/** The drag handle between two panes. Pointer drag and the arrow keys move the split; the pane limits from the manifests hold. */
function Divider({ ratio, onRatio, bounds }: { ratio: number; onRatio: (r: number) => void; bounds: (r: number, width: number) => number }): ReactNode {
	const dragging = useRef(false);
	const move = (e: PointerEvent<HTMLElement>) => {
		if (!dragging.current) return;
		const box = e.currentTarget.parentElement?.getBoundingClientRect();
		if (!box || !(box.width > 0)) return;
		onRatio(bounds((e.clientX - box.left) / box.width, box.width));
	};
	const key = (e: KeyboardEvent<HTMLElement>) => {
		const step = e.shiftKey ? 0.1 : 0.02;
		const width = e.currentTarget.parentElement?.getBoundingClientRect?.().width ?? 0;
		if (e.key === "ArrowLeft") onRatio(bounds(ratio - step, width));
		else if (e.key === "ArrowRight") onRatio(bounds(ratio + step, width));
		else return;
		e.preventDefault();
	};
	return (
		<div
			role="separator"
			aria-orientation="vertical"
			aria-label="Resize panes"
			aria-valuemin={15}
			aria-valuemax={85}
			aria-valuenow={Math.round(ratio * 100)}
			tabIndex={0}
			onPointerDown={(e) => {
				dragging.current = true;
				e.currentTarget.setPointerCapture?.(e.pointerId);
			}}
			onPointerMove={move}
			onPointerUp={() => {
				dragging.current = false;
			}}
			onPointerCancel={() => {
				dragging.current = false;
			}}
			onKeyDown={key}
			className="w-3 shrink-0 cursor-col-resize touch-none bg-neutral-500/20 outline-none hover:bg-neutral-500/40 focus-visible:bg-neutral-500/60"
		/>
	);
}

/** The main area: one or two panes side by side, a divider between them, full screen of either. On a phone only the focused pane shows. */
export function PaneHost({ systems, pair }: { systems: readonly SystemManifest[]; pair?: ReactNode }): ReactNode {
	const { layout, ctl } = useLayout();
	const wide = useIsWide();
	const count = layout.panes.length;
	const shown = !wide ? [layout.focus] : layout.full !== null ? [layout.full] : layout.panes.map((_, i) => i);
	const split = shown.length === 2;
	const first = layout.panes[0]?.route ?? "/";
	const second = layout.panes[1]?.route ?? "/";
	return (
		<div className="flex min-h-full min-w-0 flex-1" data-testid="pane-host">
			{shown.map((i, k) => {
				const p = layout.panes[i];
				if (!p) return null;
				const lim = limits(p.route, systems);
				const style = split
					? { flex: `0 0 auto`, width: `${(i === 0 ? layout.ratio : 1 - layout.ratio) * 100}%`, minWidth: lim.min || undefined, maxWidth: Number.isFinite(lim.max) ? lim.max : undefined }
					: undefined;
				return (
					<div key={i} className="contents">
						{k > 0 ? <Divider ratio={layout.ratio} onRatio={ctl.setRatio} bounds={(r, w) => ratioWithin(r, w, limits(first, systems), limits(second, systems))} /> : null}
						<section
							aria-label={titleOf(p.route, systems)}
							data-pane={i}
							data-focused={layout.focus === i ? "true" : undefined}
							style={style}
							className={`relative min-w-0 ${split ? "overflow-y-auto" : "flex-1"}`}
							onPointerDownCapture={() => ctl.focus(i)}
							onFocusCapture={() => ctl.focus(i)}
							onClick={(e) => onLinkClick(e, i, ctl)}
						>
							<PaneScope index={i}>
								<PaneChrome title={titleOf(p.route, systems)} count={count} phone={!wide} onSwitch={() => ctl.focus((i + 1) % count)} />
								<PaneBody systems={systems} pair={pair} />
							</PaneScope>
						</section>
					</div>
				);
			})}
		</div>
	);
}

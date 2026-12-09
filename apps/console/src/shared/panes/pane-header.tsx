"use client";
import { DESIGN_CATALOGUE_ENABLED, DESIGN_PATH } from "../design/enabled";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { ArrowLeft, ArrowLeftRight, Layers, Maximize2, Palette, Menu, Minimize2, X } from "lucide-react";
import type React from "react";
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import type { PaneHeaderDecl, SystemManifest } from "../manifest";
import { useIsWide } from "../ui/use-media";
import { useLayout, usePane } from "./pane-context";
import { resolvePaneRoute } from "./resolve";

/**
 * The standard pane header (work-wolfpack-0HWP4tU). A fixed frame: back, view icon and title on the left; pane controls
 * (swap sides, full screen, close) always at the right end. Between them the view fills slots:
 * status (middle), actions (right, before the controls) and an optional second row. A slot nobody fills is not drawn.
 * A view fills slots through its manifest `header` decl, or from inside with `usePaneHeader`, which wins per slot for that pane.
 * On a phone the bar shows the title, the first status item and a menu holding the actions, the pane controls and "Switch pane".
 */

/** What a view can set from inside the pane. A key left out falls back to the manifest decl. */
export interface PaneHeaderSlots {
	status?: ReactNode;
	actions?: ReactNode;
	secondRow?: ReactNode;
	/** Replaces the route title (a thread's name, a work item's title). */
	title?: string;
	/** Replaces the view icon before the title (a wolf mark). `null` draws nothing. */
	leading?: ReactNode;
}

class HeaderStore {
	private slots: PaneHeaderSlots = {};
	private version = 0;
	private listeners = new Set<() => void>();
	subscribe = (fn: () => void): (() => void) => {
		this.listeners.add(fn);
		return () => void this.listeners.delete(fn);
	};
	snapshot = (): number => this.version;
	get(): PaneHeaderSlots {
		return this.slots;
	}
	set(slots: PaneHeaderSlots): void {
		this.slots = slots;
		this.version += 1;
		for (const fn of [...this.listeners]) fn();
	}
}

const HeaderContext = createContext<HeaderStore | null>(null);

/** One per pane: wraps the header and the view so `usePaneHeader` reaches the header of its own pane. */
export function PaneHeaderProvider({ children }: { children: ReactNode }): ReactNode {
	const store = useRef<HeaderStore | null>(null);
	if (!store.current) store.current = new HeaderStore();
	return <HeaderContext.Provider value={store.current}>{children}</HeaderContext.Provider>;
}

/** Wraps a docked side panel: views inside it have no pane header, so their `usePaneHeader` cannot overwrite (or clear) the page's title and status. */
export function NoPaneHeader({ children }: { children: ReactNode }): ReactNode {
	return <HeaderContext.Provider value={null}>{children}</HeaderContext.Provider>;
}

/**
 * Sets header content for the pane this view renders in, overriding the manifest decl. Call it from the view on every render with
 * the current nodes; the header (a sibling, not a parent) redraws, the view does not. The content clears when the view unmounts.
 * Outside a pane header it does nothing.
 */
export function usePaneHeader(slots: PaneHeaderSlots): void {
	const store = useContext(HeaderContext);
	useEffect(() => {
		store?.set(slots);
	});
	useEffect(() => () => store?.set({}), [store]);
}

const has = (n: ReactNode): boolean => n !== null && n !== undefined && n !== false && n !== "";

const iconBtn = "grid min-h-11 min-w-11 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-foreground/10 hover:text-foreground disabled:pointer-events-none disabled:opacity-40";

function viewOf(route: string, systems: readonly SystemManifest[]): { title: string; Icon: ComponentType<{ className?: string }>; decl: PaneHeaderDecl } {
	const r = resolvePaneRoute(route, systems);
	if (r.kind === "not-found" && DESIGN_CATALOGUE_ENABLED && r.path === DESIGN_PATH) return { title: "Design", Icon: Palette, decl: {} };
	if (r.kind !== "route") return { title: r.kind === "pair" ? "Pair" : "Console", Icon: Layers, decl: {} };
	const sys = systems.find((s) => s.id === r.system);
	const nav = sys?.nav.find((n) => n.route === r.route.id);
	return { title: r.route.title, Icon: r.route.icon ?? nav?.icon ?? Layers, decl: r.route.header ?? {} };
}

function Controls({ count, onSwitch, phone }: { count: number; onSwitch: () => void; phone: boolean }): ReactNode {
	const pane = usePane();
	// Pane controls only exist with a second pane: a lone pane has nothing to swap, fill or close.
	if (count < 2) return null;
	return (
		<>
			{phone ? (
				<button type="button" role="menuitem" aria-label="Switch pane" onClick={onSwitch} className={`${iconBtn} w-full justify-start`}>
					<ArrowLeftRight className="size-4" />
				</button>
			) : null}
			<button type="button" role={phone ? "menuitem" : undefined} aria-label="Swap panes" onClick={pane.swap} className={iconBtn}>
				<ArrowLeftRight className="size-4" />
			</button>
			<button type="button" role={phone ? "menuitem" : undefined} aria-label={pane.isFull ? "Show both panes" : "Full screen"} onClick={() => pane.full(!pane.isFull)} className={iconBtn}>
				{pane.isFull ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
			</button>
			<button type="button" role={phone ? "menuitem" : undefined} aria-label="Close pane" onClick={pane.close} className={iconBtn}>
				<X className="size-4" />
			</button>
		</>
	);
}

/** Pane widths (px) under which the header actions, then the pane controls, move into the menu. */
const ACTIONS_INLINE_MIN = 520;
const CONTROLS_INLINE_MIN = 360;

/** Width of the element, tracked with a ResizeObserver; null until measured or when unsupported. */
function useWidth(ref: React.RefObject<HTMLElement | null>): number | null {
	const [w, setW] = useState<number | null>(null);
	useEffect(() => {
		const el = ref.current;
		if (!el || typeof ResizeObserver === "undefined") return;
		const ro = new ResizeObserver((es) => {
			const e = es[es.length - 1];
			if (e) setW(e.contentRect.width);
		});
		ro.observe(el);
		return () => ro.disconnect();
	}, [ref]);
	return w;
}

/** The header of the pane it renders in. Always shown, for every pane. */
export function PaneHeader({ systems }: { systems: readonly SystemManifest[] }): ReactNode {
	const pane = usePane();
	const { layout, ctl } = useLayout();
	const wide = useIsWide();
	const store = useContext(HeaderContext);
	const [open, setOpen] = useState(false);
	const hdr = useRef<HTMLElement | null>(null);
	const width = useWidth(hdr);
	useSyncExternalStore(store?.subscribe ?? (() => () => {}), store?.snapshot ?? (() => 0), () => 0);
	const count = layout.panes.length;
	const { title: routeTitle, Icon, decl } = viewOf(pane.route, systems);
	const set = store?.get() ?? {};
	const title = set.title ?? routeTitle;
	const Status = decl.status;
	const Actions = decl.actions;
	const Second = decl.secondRow;
	const status = has(set.status) ? set.status : Status ? <Status /> : null;
	const actions = has(set.actions) ? set.actions : Actions ? <Actions /> : null;
	const second = has(set.secondRow) ? set.secondRow : Second ? <Second /> : null;
	// Collapse by the pane's own width, not the viewport: panes split the viewport. Unmeasured: fall back to the media query.
	const inlineActions = wide && (width === null || width >= ACTIONS_INLINE_MIN);
	const inlineControls = wide && (width === null || width >= CONTROLS_INLINE_MIN);
	const menuActions = has(actions) && !inlineActions;
	const menuControls = count > 1 && !inlineControls;
	const onSwitch = () => {
		setOpen(false);
		ctl.focus((pane.index + 1) % count);
	};
	return (
		<header ref={hdr} aria-label={`${title} pane`} className="sticky top-0 z-10 min-w-0 overflow-hidden border-b border-border bg-background">
			<div className="flex min-h-14 items-center gap-2 px-2">
				<button type="button" aria-label="Back" disabled={!pane.canBack} onClick={pane.back} className={iconBtn}>
					<ArrowLeft className="size-4" />
				</button>
				{"leading" in set ? set.leading : <Icon className="size-4 shrink-0 text-muted-foreground" />}
				<h1 title={title} className="min-w-0 max-w-[40%] truncate font-title text-lg tracking-tight">{title}</h1>
				{has(status) ? (
					<div data-slot="status" className={`flex min-w-0 items-center gap-2 text-sm text-muted-foreground ${wide && inlineActions ? "flex-[1_0_auto] px-2 [&>*]:shrink-0" : "flex-1 overflow-hidden [&>*:not(:first-child)]:hidden"}`}>
						{status}
					</div>
				) : (
					<div className="flex-1" />
				)}
				{inlineActions && has(actions) ? (
					<div data-slot="actions" className="flex shrink-0 items-center gap-1">
						{actions}
					</div>
				) : null}
				{inlineControls && count > 1 ? (
					<div data-slot="controls" className="flex shrink-0 items-center">
						<Controls count={count} onSwitch={onSwitch} phone={false} />
					</div>
				) : null}
				{menuActions || menuControls ? (
					<DropdownMenu open={open} onOpenChange={setOpen}>
						<DropdownMenuTrigger aria-label="Pane menu" className={`${iconBtn} shrink-0`}>
							<Menu className="size-4" />
						</DropdownMenuTrigger>
						<DropdownMenuContent className="flex flex-col p-1">
							{menuActions ? <div className="flex items-center gap-1 border-b border-border pb-1">{actions}</div> : null}
							{menuControls ? (
								<div className="flex items-center">
									<Controls count={count} onSwitch={onSwitch} phone />
								</div>
							) : null}
						</DropdownMenuContent>
					</DropdownMenu>
				) : null}
			</div>
			{wide && has(second) ? (
				<div data-slot="second-row" className="flex items-center gap-2 border-t border-border px-3 py-1 text-sm">
					{second}
				</div>
			) : null}
		</header>
	);
}

/** True inside a pane that draws the standard header: a view then leaves its own title row out. */
export function useHasPaneHeader(): boolean {
	return useContext(HeaderContext) !== null;
}

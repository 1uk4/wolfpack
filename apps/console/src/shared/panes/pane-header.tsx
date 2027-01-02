"use client";
import { DESIGN_CATALOGUE_ENABLED, DESIGN_PATH } from "../design/enabled";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { ArrowLeft, ArrowLeftRight, Layers, Maximize2, Palette, Menu, Minimize2, PanelLeftOpen, X } from "lucide-react";
import type React from "react";
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import type { PaneHeaderDecl, SystemManifest } from "../manifest";
import { useIsWide } from "../ui/use-media";
import { useMacWindowButtons } from "../shell/electron-chrome";
import { useSidebarShare } from "../shell/sidebar-state";
import { threadRouteOf } from "./bar-thread";
import { useLayout, usePane } from "./pane-context";
import { resolvePaneRoute } from "./resolve";

/**
 * The standard pane header (work-wolfpack-0HWP4tU). A fixed frame: back, view icon and title on the left; pane controls
 * (swap sides, full screen, close) always at the right end. Between them the view fills slots:
 * status (middle), actions (right, before the controls) and an optional second row. A slot nobody fills is not drawn.
 * A view fills slots through its manifest `header` decl, or from inside with `usePaneHeader`, which wins per slot for that pane.
 * On a phone the bar shows the title, the first status item and a menu holding the actions, the pane controls and "Switch pane".
 */

/** A header action in structured form: an icon button on a wide lone pane, a labelled menu item otherwise (a checkbox item when `checked` is set). */
export interface PaneAction {
  id: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
  onSelect: () => void;
  checked?: boolean;
  disabled?: boolean;
  /** Only drawn as a menu item; the view's `actions` node covers the inline form. */
  menuOnly?: boolean;
  /** A choice list: drawn as a submenu of radio items, `value` shown selected. Menu only; `onSelect` is unused. */
  radio?: { value: string; options: readonly { value: string; label: string; swatch?: string }[]; onChange: (value: string) => void };
}

/** What a view can set from inside the pane. A key left out falls back to the manifest decl. */
export interface PaneHeaderSlots {
  status?: ReactNode;
  actions?: ReactNode;
  /** Structured actions, drawn before `actions`. When set, `actions` is the inline-only form and is left out of the menu. */
  items?: readonly PaneAction[];
  secondRow?: ReactNode;
  stats?: ReactNode;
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

const iconBtn =
  "grid min-h-11 min-w-11 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-foreground/10 hover:text-foreground disabled:pointer-events-none disabled:opacity-40";

function viewOf(route: string, systems: readonly SystemManifest[]): { title: string; Icon: ComponentType<{ className?: string }>; decl: PaneHeaderDecl } {
  const r = resolvePaneRoute(route, systems);
  if (r.kind === "not-found" && DESIGN_CATALOGUE_ENABLED && r.path === DESIGN_PATH) return { title: "Design", Icon: Palette, decl: {} };
  if (r.kind !== "route") return { title: r.kind === "pair" ? "Pair" : "Console", Icon: Layers, decl: {} };
  const sys = systems.find((s) => s.id === r.system);
  const nav = sys?.nav.find((n) => n.route === r.route.id);
  return { title: r.route.title, Icon: r.route.icon ?? nav?.icon ?? Layers, decl: r.route.header ?? {} };
}

function ActionButton({ a }: { a: PaneAction }): ReactNode {
  const I = a.icon;
  return (
    <button
      type="button"
      aria-label={a.label}
      title={a.label}
      disabled={a.disabled}
      {...(a.checked !== undefined ? { "aria-pressed": a.checked } : {})}
      onClick={a.onSelect}
      className={`${iconBtn} ${a.checked ? "bg-foreground/10 text-foreground" : ""}`}
    >
      <I className="size-4" />
    </button>
  );
}

function ActionItem({ a }: { a: PaneAction }): ReactNode {
  const I = a.icon;
  if (a.radio) {
    const r = a.radio;
    return (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger disabled={a.disabled}>
          <I className="size-4" />
          {a.label}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          <DropdownMenuRadioGroup value={r.value} onValueChange={r.onChange}>
            {r.options.map((o) => (
              <DropdownMenuRadioItem key={o.value} value={o.value} disabled={a.disabled}>
                {o.swatch ? <span aria-hidden="true" className="size-3 rounded-full border border-border" style={{ backgroundColor: o.swatch }} /> : null}
                {o.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    );
  }
  if (a.checked !== undefined)
    return (
      <DropdownMenuCheckboxItem checkAtEnd checked={a.checked} disabled={a.disabled} onCheckedChange={a.onSelect}>
        <I className="size-4" />
        {a.label}
      </DropdownMenuCheckboxItem>
    );
  return (
    <DropdownMenuItem disabled={a.disabled} onSelect={a.onSelect}>
      <I className="size-4" />
      {a.label}
    </DropdownMenuItem>
  );
}

function Controls({ count, onSwitch }: { count: number; onSwitch: () => void }): ReactNode {
  const pane = usePane();
  // Pane controls only exist with a second pane: a lone pane has nothing to swap, fill or close.
  if (count < 2) return null;
  const fullLabel = pane.isFull ? "Show both panes" : "Full screen";
  const FullIcon = pane.isFull ? Minimize2 : Maximize2;
  return (
    <>
      <DropdownMenuItem aria-label="Switch pane" onSelect={onSwitch}>
        <ArrowLeftRight className="size-4" />
        Switch pane
      </DropdownMenuItem>
      <DropdownMenuItem aria-label="Swap panes" onSelect={pane.swap}>
        <ArrowLeftRight className="size-4" />
        Swap panes
      </DropdownMenuItem>
      <DropdownMenuItem aria-label={fullLabel} onSelect={() => pane.full(!pane.isFull)}>
        <FullIcon className="size-4" />
        {fullLabel}
      </DropdownMenuItem>
      <DropdownMenuItem aria-label="Close pane" onSelect={pane.close}>
        <X className="size-4" />
        Close pane
      </DropdownMenuItem>
    </>
  );
}

/** Pane width (px) under which the header actions move into the menu. With two panes open they always do. */
const ACTIONS_INLINE_MIN = 520;

/** Width of the element, tracked with a ResizeObserver; null until measured or when unsupported. */
export function useWidth(ref: React.RefObject<HTMLElement | null>): number | null {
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
  // macOS app, sidebar collapsed: the first pane's header clears the window buttons and carries the sidebar toggle (it is a drag bar too).
  const share = useSidebarShare();
  const mac = useMacWindowButtons();
  const inset = mac && wide && pane.index === 0 && !share.shown;
  // While the inset toggle is mounted, the floating one steps aside (globals.css keys on this attribute); otherwise the floating one stays the way back in.
  useEffect(() => {
    if (!inset) return;
    document.documentElement.setAttribute("data-wp-inset-toggle", "true");
    return () => document.documentElement.removeAttribute("data-wp-inset-toggle");
  }, [inset]);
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
  // With two panes open every action collapses into the one menu, however wide the pane.
  const inlineActions = wide && count < 2 && (width === null || width >= ACTIONS_INLINE_MIN);
  const items = set.items ?? [];
  const nodeActions = has(actions) && !(items.length > 0 && !inlineActions);
  const hasActions = nodeActions || items.length > 0;
  const menuActions = hasActions && !inlineActions;
  const menuControls = count > 1;
  const hasStats = has(set.stats);
  const listRoute = systems.find((s) => s.id === "thread")?.routes[0]?.path;
  const toList = !wide && listRoute && threadRouteOf(pane.route, systems) !== null ? listRoute : null;
  const back = () => {
    if (toList && layout.panes[pane.index]?.history.at(-1) !== toList) ctl.navigate(pane.index, toList);
    else pane.back();
  };
  const onSwitch = () => {
    setOpen(false);
    ctl.focus((pane.index + 1) % count);
  };
  return (
    <header
      ref={hdr}
      aria-label={`${title} pane`}
      className="@container/pane sticky top-0 z-10 min-w-0 shrink-0 overflow-hidden border-b border-border bg-background"
    >
      <div
        data-lights-inset={inset ? "true" : undefined}
        className={`flex min-h-14 items-center gap-2 px-2${hasStats ? " @max-[800px]/pane:flex-wrap @max-[800px]/pane:pb-1.5" : ""}${inset ? " wp-drag wp-lights-gutter" : ""}`}
      >
        <button type="button" aria-label={toList ? "Back to list" : "Back"} disabled={!toList && !pane.canBack} onClick={back} className={iconBtn}>
          <ArrowLeft className="size-4" />
        </button>
        {inset ? (
          <button type="button" aria-label="Open sidebar" aria-expanded={false} onClick={share.open} className={iconBtn}>
            <PanelLeftOpen className="size-4" />
          </button>
        ) : null}
        {"leading" in set ? set.leading : <Icon className="size-4 shrink-0 text-muted-foreground" />}
        {/* With stats the title is what gives way: on one row it shrinks first, on two it takes what the state leaves. */}
        <h1
          title={title}
          className={`max-w-[40%] truncate font-title text-lg tracking-tight${hasStats ? " min-w-8 shrink-[100] @max-[800px]/pane:max-w-max @max-[800px]/pane:grow-[999] @max-[800px]/pane:basis-0" : " min-w-0"}`}
        >
          {title}
        </h1>
        {has(status) ? (
          <div
            data-slot="status"
            className={`flex min-w-0 items-center gap-2 text-sm text-muted-foreground ${hasStats ? "flex-[0_0_auto] @max-[800px]/pane:flex-[1_0_auto]" : wide && inlineActions ? "flex-[1_0_auto] px-2 [&>*]:shrink-0" : "flex-1 overflow-hidden [&>*:not(:first-child)]:hidden"}`}
          >
            {status}
          </div>
        ) : (
          <div className="flex-1" />
        )}
        {hasStats ? (
          <div data-slot="stats" className="flex flex-[1_0_auto] @max-[800px]/pane:order-last @max-[800px]/pane:min-w-0 @max-[800px]/pane:basis-full">
            {set.stats}
          </div>
        ) : null}
        {inlineActions && hasActions ? (
          <div data-slot="actions" className="flex shrink-0 items-center gap-1">
            {items
              .filter((a) => !a.menuOnly && !a.radio)
              .map((a) => (
                <ActionButton key={a.id} a={a} />
              ))}
            {has(actions) ? actions : null}
          </div>
        ) : null}
        {menuActions || menuControls ? (
          <DropdownMenu open={open} onOpenChange={setOpen}>
            <DropdownMenuTrigger aria-label="Pane menu" className={`${iconBtn} shrink-0`}>
              <Menu className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent className="flex flex-col p-1">
              {menuActions ? items.map((a) => <ActionItem key={a.id} a={a} />) : null}
              {menuActions && nodeActions ? <div className="flex items-center gap-1 px-1">{actions}</div> : null}
              {menuActions && menuControls ? <DropdownMenuSeparator /> : null}
              {menuControls ? <Controls count={count} onSwitch={onSwitch} /> : null}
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

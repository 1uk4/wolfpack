"use client";
import { Fragment, useRef, useState, type ComponentType, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import type { RouteDef, SystemManifest } from "../manifest";
import dynamic from "next/dynamic";
import { DESIGN_CATALOGUE_ENABLED, DESIGN_PATH } from "../design/enabled";
import { EmptyPage } from "../ui/empty-page";
import { useIsWide } from "../ui/use-media";
import { clampRatio, MAX_PANES } from "./layout";
import { dragsRoute, draggedRoute } from "./route-drag";
import { PaneScope, useLayout, usePane, type PaneController } from "./pane-context";
import { PaneHeader, PaneHeaderProvider } from "./pane-header";
import { resolvePaneRoute } from "./resolve";
import { useSlide } from "./use-slide";

/** Loaded only when the flag is on (a compile-time constant), so a product build carries no catalogue chunk. */
// The flag test is inline and literal so the bundler drops the import() (and the catalogue chunk) from a product build.
let DesignCatalogue: ComponentType | null = null;
if (process.env.NEXT_PUBLIC_DESIGN_CATALOGUE === "1" || process.env.NODE_ENV === "development") {
  DesignCatalogue = dynamic(() => import("../design/catalogue").then((m) => m.DesignCatalogue));
}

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

function PaneContent({ systems, pair }: { systems: readonly SystemManifest[]; pair?: ReactNode }): ReactNode {
  const [slide, slid] = useSlide(usePane().route, systems);
  return (
    <div className="contents" data-slide={slide} onAnimationEnd={(e) => void (e.animationName.startsWith("wp-slide") && slid())}>
      <PaneBody systems={systems} pair={pair} />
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
  if (found.kind === "not-found" && DESIGN_CATALOGUE_ENABLED && DesignCatalogue && found.path === DESIGN_PATH) return <DesignCatalogue />;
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
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the ARIA window splitter: a focusable separator that takes keys and drags
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize panes"
      aria-valuemin={15}
      aria-valuemax={85}
      aria-valuenow={Math.round(ratio * 100)}
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the ARIA window splitter is focusable by spec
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

const zoneBase =
  "flex items-center justify-center rounded-lg border-2 border-dashed border-primary/60 bg-primary/10 text-sm font-medium text-foreground transition-colors";

/** The drop zones over the main area while a sidebar route is dragged: halves for one visible pane, one zone per pane for two. */
function DropZones({
  shown,
  ratio,
  replace,
  onDrop,
}: {
  shown: number[];
  ratio: number;
  replace: boolean;
  onDrop: (side: "left" | "right", route: string) => void;
}): ReactNode {
  const [hot, setHot] = useState<string | null>(null);
  // Full screen with two panes: only the shown pane has a zone, and it replaces that pane (the side is its index).
  const zones = replace && shown.length === 1 ? ([shown[0] === 0 ? "left" : "right"] as const) : (["left", "right"] as const);
  return (
    <div className="absolute inset-0 z-30 flex gap-3 p-2" data-testid="drop-zones">
      {zones.map((side, k) => (
        <div
          key={side}
          data-testid={`drop-zone-${side}`}
          data-hot={hot === side || undefined}
          style={{ flex: `${shown.length === 2 ? (k === 0 ? ratio : 1 - ratio) : 1} 1 0%` }}
          className={`${zoneBase} data-[hot]:border-solid data-[hot]:bg-primary/25`}
          onDragOver={(e) => {
            if (!dragsRoute(e.dataTransfer)) return;
            e.preventDefault();
            e.stopPropagation();
            try {
              e.dataTransfer.dropEffect = e.dataTransfer.effectAllowed === "move" ? "move" : "copy";
            } catch {
              /* read-only in some browsers */
            }
            setHot(side);
          }}
          onDragLeave={() => setHot((h) => (h === side ? null : h))}
          onDrop={(e) => {
            const route = draggedRoute(e.dataTransfer);
            if (!route) return;
            e.preventDefault();
            e.stopPropagation();
            setHot(null);
            onDrop(side, route);
          }}
        >
          {replace ? "Replace" : side === "left" ? "Open left" : "Open right"}
        </div>
      ))}
    </div>
  );
}

/** The main area: one or two panes side by side, a divider between them, full screen of either. On a phone only the focused pane shows. */
export function PaneHost({ systems, pair }: { systems: readonly SystemManifest[]; pair?: ReactNode }): ReactNode {
  const { layout, ctl } = useLayout();
  const wide = useIsWide();
  const shown = !wide ? [layout.focus] : layout.full !== null ? [layout.full] : layout.panes.map((_, i) => i);
  const split = shown.length === 2;
  const [dragging, setDragging] = useState(false);
  const first = layout.panes[0]?.route ?? "/";
  const second = layout.panes[1]?.route ?? "/";
  return (
    <div
      className="relative flex min-h-full min-w-0 flex-1 md:min-h-0"
      data-testid="pane-host"
      onDragOver={(e) => {
        if (wide && dragsRoute(e.dataTransfer)) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDragEnd={() => setDragging(false)}
      onDrop={() => setDragging(false)}
    >
      {wide && dragging ? (
        <DropZones
          shown={shown}
          ratio={layout.ratio}
          replace={layout.panes.length >= MAX_PANES}
          onDrop={(side, route) => {
            setDragging(false);
            ctl.openAt(side, route);
          }}
        />
      ) : null}
      {shown.map((i, k) => {
        const p = layout.panes[i];
        if (!p) return null;
        const lim = limits(p.route, systems);
        const style = split
          ? {
              flex: `${i === 0 ? layout.ratio : 1 - layout.ratio} 1 0%`,
              minWidth: lim.min || undefined,
              maxWidth: Number.isFinite(lim.max) ? lim.max : undefined,
            }
          : undefined;
        return (
          <Fragment key={p.id}>
            {k > 0 ? (
              <Divider ratio={layout.ratio} onRatio={ctl.setRatio} bounds={(r, w) => ratioWithin(r, w, limits(first, systems), limits(second, systems))} />
            ) : null}
            {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events -- container handles bubbled keys/clicks for its focusable children */}
            <section
              aria-label={titleOf(p.route, systems)}
              data-pane={i}
              data-focused={layout.focus === i ? "true" : undefined}
              style={style}
              className={`relative flex min-w-0 flex-col md:min-h-0 data-bar-reserve:pb-[max(0px,calc(var(--chat-bar-reserve)_-_var(--tab-bar-h)))] max-md:data-bar-reserve:has-[[data-bar-room]]:pb-0! ${split ? "overflow-y-auto overflow-x-hidden" : "flex-1 md:overflow-y-auto md:overflow-x-hidden"}`}
              onPointerDownCapture={() => ctl.focus(i)}
              onFocusCapture={() => ctl.focus(i)}
              onClick={(e) => onLinkClick(e, i, ctl)}
            >
              <PaneScope index={i}>
                <PaneHeaderProvider>
                  <PaneHeader systems={systems} />
                  <PaneContent systems={systems} pair={pair} />
                </PaneHeaderProvider>
              </PaneScope>
            </section>
          </Fragment>
        );
      })}
    </div>
  );
}

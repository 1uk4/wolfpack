// Scroll room under the floating bar, per pane. The old bar set --chat-bar-reserve and the page's <main> padded itself; with panes the scrolling
// element is each pane's body, so the bar marks (data-bar-reserve) only the panes it floats over, and pane-host pads those.
import { cn } from "../ui/cn";
import type { SystemManifest } from "../manifest";
import { threadRouteOf } from "../panes/bar-thread";
import { resolvePaneRoute } from "../panes/resolve";

/** Full-height screens (the graph canvas, a thread page) run under the bar; every other page scrolls, so the open bar reserves room under its content. */
export function fullHeightRoute(route: string, systems: readonly SystemManifest[]): boolean {
  const r = resolvePaneRoute(route, systems);
  return (r.kind === "route" && r.system === "graph") || threadRouteOf(route, systems) !== null;
}

export interface HRect {
  left: number;
  width: number;
}

/**
 * The indices of the panes that get the reserve: the bar overlaps the pane's horizontal extent (it always sits at the bottom edge), and the pane
 * scrolls. On a phone (not wide) the dock reserves whatever pane shows, as the old bar did.
 */
export function reservedPanes(bar: HRect, panes: readonly (HRect & { index: number; scrolls: boolean })[], wide: boolean): number[] {
  return panes.filter((p) => bar.left < p.left + p.width && bar.left + bar.width > p.left && (p.scrolls || !wide)).map((p) => p.index);
}

/**
 * Scroll room under the bar, in px. Wide: the bar's height plus 32. Phone: from the bar's top edge to the viewport bottom, so an overflowing pane
 * is covered too. <main>'s tab-bar padding does not help here: a long page overflows its min-h-full pane, and main pads after the pane box, not after
 * the overflow (seen on Loops at 390).
 */
export function barReserve(height: number, top: number, wide: boolean, viewportH: number): string {
  const px = wide ? Math.ceil(height) + 32 : Math.ceil(Math.max(height, viewportH - top));
  return `${px}px`;
}

/** The bar's CSS bottom: a sheet sits on the keyboard inset; a docked-keyboard inset floats above it; otherwise above the tab bar and safe area. */
export function floatingBottom(inset: number, sheet: boolean): number | string {
  if (sheet) return inset;
  return inset > 0 ? `calc(${inset}px + 0.5rem)` : "calc(max(var(--tab-bar-h, 0px), var(--safe-bottom, 0px)) + 0.5rem)";
}

/** The floating phone bar's tallest size, so a long questionnaire scrolls inside it below the status bar. A docked bar shrinks with the thread page instead. */
export const FLOATING_MAX_HEIGHT = "calc(var(--dvh) - var(--safe-top, 0px) - var(--tab-bar-h, 0px) - 1rem)";

/** The bar card's class: a sheet's card is transparent (contents); a docked bar is bare; a floating bar is a bordered card, ringed while a drop hovers. */
export function barCardClass(sheet: boolean, docked: boolean, dropping: boolean): string {
  if (sheet) return "contents";
  return cn("flex min-h-0 flex-col px-0.5 pt-0.5 pb-1", !docked && "rounded-2xl border bg-card shadow-sm", dropping && "ring-2 ring-(color:--thread-accent)");
}

export const paneSections = () => Array.from(document.querySelectorAll<HTMLElement>("[data-pane]"));
export const clearReserve = (): void => {
  document.documentElement.style.removeProperty("--chat-bar-reserve");
  for (const s of paneSections()) s.removeAttribute("data-bar-reserve");
};

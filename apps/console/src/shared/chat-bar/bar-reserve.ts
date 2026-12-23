// Scroll room under the floating bar, per pane. The old bar set --chat-bar-reserve and the page's <main> padded itself; with panes the scrolling
// element is each pane's body, so the bar marks (data-bar-reserve) only the panes it floats over, and pane-host pads those. Pure: rects and routes in.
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

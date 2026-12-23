// Where the bar's thread sits among the panes. Pure: the layout and the manifests in, answers out.
// The old bar compared the browser path with the thread's page; now the page is the FOCUSED pane's route.
import { threadSlug } from "../thread/thread-adapter";
import type { AttachedRef } from "../thread/chat-bar";
import type { SystemManifest } from "../manifest";
import type { Layout } from "../panes/layout";
import { threadRouteOf } from "../panes/bar-thread";

/** The pane route that shows thread `threadId` (the thread system's single-thread route). */
export function threadPaneRoute(threadId: string): string {
  return `/threads?${new URLSearchParams({ id: threadId }).toString()}`;
}

/** The thread the focused pane shows (null when it shows another page). */
export function focusedThread(layout: Layout, systems: readonly SystemManifest[]): string | null {
  const p = layout.panes[layout.focus];
  return p ? threadRouteOf(p.route, systems) : null;
}

/** The index of the pane showing `threadId`, the focused one first; -1 when none does. */
export function paneShowing(layout: Layout, systems: readonly SystemManifest[], threadId: string): number {
  const order = [layout.focus, ...layout.panes.map((_, i) => i).filter((i) => i !== layout.focus)];
  return (
    order.find((i) => {
      const p = layout.panes[i];
      return !!p && threadRouteOf(p.route, systems) === threadId;
    }) ?? -1
  );
}

/** Is the focused pane the attached thread's own page (where the pane's composer is the chat and the bar docks into it)? */
export function onOwnThreadPage(layout: Layout, systems: readonly SystemManifest[], ref: Pick<AttachedRef, "threadId"> | null): boolean {
  return !!ref && focusedThread(layout, systems) === ref.threadId;
}

const wolfOf = (threadId: string): string => (threadId.includes("/") ? threadId.slice(0, threadId.indexOf("/")) : "");

/**
 * The ONE predicate for "the floating chat floats over another thread's page": the thread the focused pane shows, when a different thread
 * is attached. The swap pill reads it, and the pane composer stepping aside would read the same answer.
 */
export function swapTarget(
  layout: Layout,
  systems: readonly SystemManifest[],
  attached: Pick<AttachedRef, "threadId"> | null,
): { wolf: string; slug: string; threadId: string } | null {
  const shown = focusedThread(layout, systems);
  if (!shown || !attached || shown === attached.threadId) return null;
  const wolf = wolfOf(shown);
  return { wolf, slug: threadSlug(wolf, shown), threadId: shown };
}

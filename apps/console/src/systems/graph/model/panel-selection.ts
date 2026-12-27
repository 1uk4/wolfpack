/** The Knowledge page's selection model: one node id shared by the graph and the docked panel. */

import { KB_PATH, type PanelScope } from "../../../shared/panel-scope";

/** The panel tab that shows a node: a KB entry opens in the Knowledge tab (`kb`); other nodes name none. */
export function tabForNode(id: string | null): string | null {
  return id?.startsWith("ent:") ? "kb" : null;
}

/** What a panel's `onFocusNode(id)` selects: the empty id (Back to the list) clears it. */
export function panelSelection(id: string): string | null {
  return id === "" ? null : id;
}

/** The address a picked node opens in the panel (its tab, other query kept), or null when no tab shows it. The canvas click and the search box both go through this. */
export function selectionHref(id: string | null, query: URLSearchParams): string | null {
  const tab = tabForNode(id);
  if (!tab) return null;
  const q = new URLSearchParams(query);
  q.set("tab", tab);
  return `#${KB_PATH}?${q.toString()}`;
}

/** The Threads route for a thread id (`<wolf>/<thread>`). */
export function threadAddress(id: string): string {
  return `#/threads?id=${encodeURIComponent(id)}`;
}

export type NodeAction = { kind: "thread"; wolf: string; href: string } | { kind: "wolf"; wolf: string; href: string };
/** What the dock offers for a selected node. A thread node (`thr:<id>`) opens its thread's route; a wolf node (`wolf:<name>`) opens its home thread. Anything else: null. */
export function nodeAction(id: string | null, threads: readonly { id: string; wolf: string }[]): NodeAction | null {
  if (id?.startsWith("wolf:") && id.length > 5) {
    const wolf = id.slice(5);
    return { kind: "wolf", wolf, href: threadAddress(`${wolf}/home`) };
  }
  if (id?.startsWith("thr:") && id.length > 4) {
    const t = threads.find((x) => x.id === id.slice(4));
    return t ? { kind: "thread", wolf: t.wolf, href: threadAddress(id.slice(4)) } : null;
  }
  return null;
}

/**
 * The panel scope a selected node gives: nothing selected is All wolves, a wolf node is that wolf, a thread node is its wolf plus its feature.
 * The roster (`data.threads`) has no kind, so a feature thread is one bound to a work item whose id (`<wolf>/<feature>`) is not `home`; any other thread is just its wolf.
 */
export function scopeForNode(id: string | null, threads: readonly { id: string; wolf: string; workNode: string | null }[]): PanelScope {
  if (id?.startsWith("wolf:") && id.length > 5) return { wolf: id.slice(5) };
  if (id?.startsWith("thr:") && id.length > 4) {
    const t = threads.find((x) => x.id === id.slice(4));
    if (!t) return {};
    const feature = t.id.split("/")[1];
    return t.workNode && feature && feature !== "home" ? { wolf: t.wolf, feature } : { wolf: t.wolf };
  }
  return {};
}

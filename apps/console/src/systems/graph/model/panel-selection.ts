/** The Knowledge page's selection model: one node id shared by the graph and the docked panel. */

import { KB_PATH } from "../../../shared/panel-scope";
export { KB_PATH };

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

/** What the dock offers for a selected node. A thread node (`thr:<id>`) opens its thread's route; a wolf node (`wolf:<name>`) opens its home thread and can scope the panel to that wolf. Anything else: null. */
/** The Threads route for a thread id (`<wolf>/<thread>`). */
export function threadAddress(id: string): string {
	return `#/threads?id=${encodeURIComponent(id)}`;
}

export type NodeAction = { kind: "thread"; wolf: string; href: string } | { kind: "wolf"; wolf: string; href: string };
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

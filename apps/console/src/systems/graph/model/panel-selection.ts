/** The Knowledge page's selection model: one node id shared by the graph and the docked panel. */

/** The Knowledge page's route path (the graph system's route). */
export const KB_PATH = "/kb";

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

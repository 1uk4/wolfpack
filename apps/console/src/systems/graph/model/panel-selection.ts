/** The Knowledge page's selection model: one node id shared by the graph and the docked panel. */

/** The panel tab that shows a node: a KB entry opens in the Knowledge tab (`kb`); other nodes name none. */
export function tabForNode(id: string | null): string | null {
	return id?.startsWith("ent:") ? "kb" : null;
}

/** What a panel's `onFocusNode(id)` selects: the empty id (Back to the list) clears it. */
export function panelSelection(id: string): string | null {
	return id === "" ? null : id;
}

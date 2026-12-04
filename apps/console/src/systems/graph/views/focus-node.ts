import { parseHash } from "../../../shared/shell/hash-router";

/** The node id of `#/graph?focus=<id>` (the manifest's `links.focus`), or null when the link names none. */
export function focusParam(hash: string): string | null {
	const v = parseHash(hash).query.get("focus")?.trim();
	return v ? v : null;
}

/** What the renderer offers a focus link. */
export interface FocusTarget {
	nodesOnMap(ids: readonly string[]): Set<string>;
	focusOn(ids: readonly string[], maxK?: number, animate?: boolean): boolean;
	setOverlayHighlight(h: { nodeId?: string } | null): void;
}

/** Centres the camera on the node and rings it. False (nothing done) when the node is not on the map, e.g. a work item the layers hide. */
export function focusNode(r: FocusTarget, id: string, animate: boolean): boolean {
	if (!r.nodesOnMap([id]).has(id)) return false;
	r.focusOn([id], 3, animate);
	r.setOverlayHighlight({ nodeId: id });
	return true;
}

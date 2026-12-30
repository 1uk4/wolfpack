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
  setSelectedNode(id: string | null): void;
}

/** Centres the camera on the node, keeps its label shown and rings it. False (only the old label dropped) when the node is not on the map, e.g. a work item the layers hide. */
export function focusNode(r: FocusTarget, id: string, animate: boolean): boolean {
  if (!r.nodesOnMap([id]).has(id)) {
    r.setSelectedNode(null);
    return false;
  }
  r.focusOn([id], 3, animate);
  r.setSelectedNode(id);
  r.setOverlayHighlight({ nodeId: id });
  return true;
}

/** The hash with one query parameter removed and the rest (the panel's `tab`, other links) kept; the path stays. */
export function hashWithoutParam(hash: string, name: string): string {
  const [path = "", query = ""] = hash.split("?", 2);
  const q = new URLSearchParams(query);
  q.delete(name);
  return q.size ? `${path}?${q.toString()}` : path;
}

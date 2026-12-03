/**
 * THE ACTIVITY PAGE'S URL CONTRACT (work-wolfpack-vIPcNeB). Filters live in the page's query string, and the same keys go to the hub's
 * GET /v1/activity/history. A graph node id in `?target=` (ent:, work:, mach:, ws:) is mapped to the hub's targetKind/targetId with the
 * shared protocol mapping, so the graph and the history agree on ids. Pure and browser-safe.
 */
import { activityTargetToPackGraphId, packGraphIdToActivityTarget, type ActivityTarget } from "@wolfpack/protocol";

/** The filters the page shows, as query param names. */
export const HISTORY_FILTER_KEYS = ["verb", "actor", "workspace", "target", "since", "until"] as const;
const PASS_THROUGH = ["verb", "actor", "workspace", "since", "until", "limit", "cursor"] as const;

/** Page query string -> hub query (string values; blank ones dropped; `target` expanded; an unmappable `target` is dropped). */
export function historyQueryFromParams(params: { get(name: string): string | null }): Record<string, string> {
	const out: Record<string, string> = {};
	const target = params.get("target")?.trim();
	if (target) {
		const t = packGraphIdToActivityTarget(target);
		if (t) {
			out.targetKind = t.kind;
			out.targetId = t.id;
		}
	}
	for (const k of PASS_THROUGH) {
		const v = params.get(k)?.trim();
		if (v) out[k] = v;
	}
	return out;
}

/** "History" link for a graph node, or null where the node has no activity target. */
export function activityHrefForGraphId(nodeId: string): string | null {
	return packGraphIdToActivityTarget(nodeId) ? `/activity?target=${encodeURIComponent(nodeId)}` : null;
}

/** A history row's target -> the graph focus link (`/?focus=<node id>`), or null where the map draws no node. */
export function graphHrefForTarget(target: Pick<ActivityTarget, "kind" | "id">): string | null {
	const id = activityTargetToPackGraphId(target);
	return id ? `/?focus=${encodeURIComponent(id)}` : null;
}

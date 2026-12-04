/**
 * THE ACTIVITY PAGE'S URL CONTRACT (work-wolfpack-vIPcNeB, ported). Filters live in the page's query string, and the same keys go to the hub's
 * GET /v1/activity/history. A graph node id in `?target=` (ent:, work:, mach:, ws:) is mapped to the hub's targetKind/targetId with the
 * shared protocol mapping, so the graph and the history agree on ids. Pure and browser-safe.
 */
import { ACTIVITY_TARGET_KINDS, activityTargetToPackGraphId, packGraphIdToActivityTarget, type ActivityTarget } from "@wolfpack/protocol";
import { hashRoute } from "../../../shared/manifest";

/** The target filter: a graph node id (work:, ent:, ...), a bare full work id (work-demo-Abc1234), or kind:id (thread:t9, work-item:work-demo-Abc1234). */
function parseTargetFilter(raw: string): { kind: string; id: string } | null {
	const node = packGraphIdToActivityTarget(raw);
	if (node) return node;
	if (/^work-[A-Za-z0-9_]+-[A-Za-z0-9_]+$/.test(raw)) return { kind: "work-item", id: raw };
	const i = raw.indexOf(":");
	const kind = raw.slice(0, i);
	if (i > 0 && i < raw.length - 1 && (ACTIVITY_TARGET_KINDS as readonly string[]).includes(kind)) return { kind, id: raw.slice(i + 1) };
	return null;
}

/** The filters the page shows, as query param names. */
export const HISTORY_FILTER_KEYS = ["verb", "actor", "workspace", "target", "since", "until"] as const;
const PASS_THROUGH = ["verb", "actor", "workspace", "since", "until", "limit", "cursor"] as const;

/** Page query string -> hub query (string values; blank and unknown ones dropped; `target` expanded; an unmappable `target` is dropped). */
export function historyQueryFromParams(params: { get(name: string): string | null }): Record<string, string> {
	const out: Record<string, string> = {};
	const target = params.get("target")?.trim();
	if (target) {
		const t = parseTargetFilter(target);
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

/** The last millisecond of a `YYYY-MM-DD` day (UTC), or null when the text is not a date. An `until` day filter runs through that whole day. */
export function dayEndMs(day: string): number | null {
	const start = Date.parse(day);
	return Number.isFinite(start) ? start + 86_399_999 : null;
}

/** "History" link (a hash route) for a graph node, or null where the node has no activity target. */
export function activityHrefForGraphId(nodeId: string): string | null {
	return packGraphIdToActivityTarget(nodeId) ? hashRoute("/activity", { target: nodeId }) : null;
}

/** A history row's target -> the graph node id the map draws it as, or null where the map has none. The page builds the link with the graph's `links.focus`. */
export function graphNodeIdForTarget(target: Pick<ActivityTarget, "kind" | "id">): string | null {
	return activityTargetToPackGraphId(target) ?? null;
}

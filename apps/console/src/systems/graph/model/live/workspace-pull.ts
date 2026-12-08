/**
 * WORKSPACE PULL (pure): the workspace is malleable. While a wolf works in a workspace, that workspace's bubble (centre, members and
 * the shape that follows them) drifts toward the wolf; with several wolves, toward their centroid. A live visual offset only: it is
 * never saved to positions. work-wolfpack-a2jRuOS.
 */
import type { Pt } from "./live-rings";
import type { LiveTuning } from "./live-tuning";

export interface WsRest { id: string; centre: Pt }
/** A wolf that is working now: the workspaces it works in (names, no `ws:` prefix) and where its badge is drawn (world). */
export interface WorkingWolf { workspaces: readonly string[]; pos: Pt }

/** The offset each pulled workspace is drawn at (share `wsPull` of the way to the centroid of its working wolves). Absent = at rest; motion off = none. */
export function workspaceGoals(groups: readonly WsRest[], working: readonly WorkingWolf[], t: Pick<LiveTuning, "wsPull">, reduced: boolean): Map<string, Pt> {
	const out = new Map<string, Pt>();
	if (reduced) return out;
	for (const g of groups) {
		const name = g.id.replace(/^ws:/, "");
		const here = working.filter((w) => w.workspaces.includes(name));
		if (here.length === 0) continue;
		const cx = here.reduce((s, w) => s + w.pos.x, 0) / here.length;
		const cy = here.reduce((s, w) => s + w.pos.y, 0) / here.length;
		out.set(g.id, { x: (cx - g.centre.x) * t.wsPull, y: (cy - g.centre.y) * t.wsPull });
	}
	return out;
}

/** One frame of the ease: an exponential approach with time constant `wsEaseSec` (dt clamped like the other springs). */
export function easeOffset(cur: Pt, goal: Pt, dtSec: number, t: Pick<LiveTuning, "wsEaseSec">): Pt {
	const dt = Math.min(Math.max(dtSec, 0), 0.05);
	const a = 1 - Math.exp(-dt / Math.max(t.wsEaseSec, 0.05));
	return { x: cur.x + (goal.x - cur.x) * a, y: cur.y + (goal.y - cur.y) * a };
}

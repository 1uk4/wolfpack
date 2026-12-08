/**
 * WORKSPACE PULL (pure): the workspace is malleable. While a wolf works in a workspace, that workspace's node and its branch tree (the Factory link stretches) drifts toward the wolf; with several wolves, toward their centroid. A live visual offset only: it is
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

/** The nodes a workspace pull moves: the Workspace node and its branch nodes (there is no trunk node). The Factory link stretches; work, KB and the dom: node stay put. */
export function pulledNodes(tree: { members: readonly string[] } | undefined, drawn: readonly string[]): string[] {
	const have = new Set(drawn);
	return (tree?.members ?? []).filter((m) => (m.startsWith("br:") || m.startsWith("facs:")) && have.has(m));
}

/** One frame of the ease: an exponential approach with time constant `wsEaseSec` (dt clamped like the other springs). */
export function easeOffset(cur: Pt, goal: Pt, dtSec: number, t: Pick<LiveTuning, "wsEaseSec">): Pt {
	const dt = Math.min(Math.max(dtSec, 0), 0.05);
	const a = 1 - Math.exp(-dt / Math.max(t.wsEaseSec, 0.05));
	return { x: cur.x + (goal.x - cur.x) * a, y: cur.y + (goal.y - cur.y) * a };
}

export interface ActiveThread { id: string; wolf: string; /** The workspace the activity event itself carried. */ eventWs?: string }
/**
 * One entry per active thread whose workspace is known: focus-changed beats the event's own `workspace`, which beats the pack graph's
 * thread `in` edge; a thread with none falls back to its wolf's workspace only when the wolf is in exactly one. `pos` is the wolf's badge.
 */
export function workingThreads(
	active: readonly ActiveThread[],
	src: { packWs: ReadonlyMap<string, string>; focusWs: ReadonlyMap<string, string>; wolfWs: ReadonlyMap<string, readonly string[]>; pos: (wolf: string) => Pt | null },
): WorkingWolf[] {
	const out: WorkingWolf[] = [];
	for (const t of active) {
		const pos = src.pos(t.wolf);
		if (!pos) continue;
		const own = src.focusWs.get(t.id) ?? t.eventWs ?? src.packWs.get(t.id);
		const fallback = src.wolfWs.get(t.wolf);
		const ws = own ?? (fallback?.length === 1 ? fallback[0] : undefined);
		if (ws) out.push({ workspaces: [ws], pos });
	}
	return out;
}

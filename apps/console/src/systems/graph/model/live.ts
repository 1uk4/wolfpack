import { activityTargetToPackGraphId, type ActivityEvent } from "@wolfpack/protocol";

/** A wolf's current errand on the map: the graph node it is visiting until `until` (epoch ms). */
export interface Errand { target: string; until: number }

/**
 * Folds a `pack.activity` event into the errands, keyed by wolf node id (`wolf:<name>`). Only events that name a wolf and a drawn target
 * start an errand; it lasts the event's `ttlMs`. Expired errands are dropped. Pure: returns a new map.
 */
export function applyActivity(errands: ReadonlyMap<string, Errand>, ev: ActivityEvent, nodeIds: ReadonlySet<string>, now: number): Map<string, Errand> {
	const out = new Map<string, Errand>();
	for (const [k, e] of errands) if (e.until > now) out.set(k, e);
	const wolf = ev.actor.wolf;
	const target = ev.target ? activityTargetToPackGraphId(ev.target) : null;
	if (wolf && target && nodeIds.has(target)) out.set(`wolf:${wolf}`, { target, until: ev.ts + ev.ttlMs });
	return out;
}

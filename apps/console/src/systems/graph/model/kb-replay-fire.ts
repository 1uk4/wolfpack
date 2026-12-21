// Replay as live nerves (pure): batches become pulses on a replay clock, so the replayer draws through the live KB nerve draw.
import { WINDOW_MS, type Batch } from "./kb-replay";
import { KB_NERVE_GLOW_MS, KB_NERVE_MS, KB_PULSE_MS, kbNerveState, kbPulseKind, type KbPulse } from "./live/kb-life";

/** The 24h window plays in this many ms of replay time (compressed real time). */
export const REPLAY_TOTAL_MS = 48_000;
/** Paths fired per batch; the rest are counted ("+N more"). */
export const MAX_FIRED_PATHS = 60;
/** How long one batch's nerve lives: the run, the lit path and the final ring. */
export const NERVE_LIFE_MS = KB_NERVE_MS + KB_NERVE_GLOW_MS + KB_PULSE_MS;

/** Fire times (replay ms), same order as `starts` (each batch's compressed start). In time order; a batch whose start falls before the previous one's nerve is over waits for it. */
export function scheduleFires(starts: readonly number[]): number[] {
	const out = new Array<number>(starts.length);
	let free = -Infinity;
	for (const i of Array.from(starts, (_, j) => j).sort((a, b) => starts[a]! - starts[b]! || a - b)) {
		out[i] = Math.max(starts[i]!, free);
		free = out[i]! + NERVE_LIFE_MS;
	}
	return out;
}

/** One pulse per changed entry (path domain, sections, entry), all starting at `fireAt`; `more` counts the changes past the cap. */
export function batchPulses(b: Batch, fireAt: number): { pulses: KbPulse[]; more: number } {
	const pulses = b.changes.slice(0, MAX_FIRED_PATHS).map((c): KbPulse => {
		const path = c.path ?? [];
		const domain = c.domain ?? path[0]?.id;
		const sections = path.slice(1).map((p) => p.id);
		return {
			id: `${b.id}:${c.entryId}`,
			kind: kbPulseKind(c.action),
			outcome: c.action,
			...(c.title ? { title: c.title } : {}),
			entryId: c.entryId,
			...(domain ? { domain } : {}),
			...(sections.length ? { section: sections[sections.length - 1]!, sectionPath: sections } : {}),
			at: fireAt,
		};
	});
	return { pulses, more: Math.max(0, b.changes.length - MAX_FIRED_PATHS) };
}

/** The pulses on screen at the replay clock `now`: fired and not yet done. Pure in (pulses, now), so pause and seek need no state. */
export const activePulses = (all: readonly KbPulse[], now: number): KbPulse[] => all.filter((p) => p.at <= now && kbNerveState(p, now, false).phase !== "done");

/** A scrub this close (replay ms) to a batch's fire time lands on it and fires it from the start. */
export const SNAP_MS = 400;

export interface ReplayTimeline {
	/** Batches in time order with their real time and fire time (replay ms). */
	list: { id: string; at: number; fire: number; more: number }[];
	pulses: KbPulse[];
	/** Length of the replay clock: the compressed window, longer when batches queue past it. Ticks, slider and label all use it. */
	end: number;
}

/** The whole replay for `batches` as of the frozen `now`. */
export function timelineOf(batches: readonly Batch[], now: number): ReplayTimeline {
	const asc = [...batches].sort((x, y) => x.at - y.at);
	const fires = scheduleFires(asc.map((b) => ((b.at - (now - WINDOW_MS)) / WINDOW_MS) * REPLAY_TOTAL_MS));
	const fired = asc.map((b, i) => batchPulses(b, fires[i]!));
	return {
		list: asc.map((b, i) => ({ id: b.id, at: b.at, fire: fires[i]!, more: fired[i]!.more })),
		pulses: fired.flatMap((f) => f.pulses),
		end: Math.max(REPLAY_TOTAL_MS, (fires[fires.length - 1] ?? 0) + NERVE_LIFE_MS),
	};
}

/** The fire time a scrub to `v` snaps to (a batch within SNAP_MS), else undefined. */
export const snapFire = (tl: ReplayTimeline, v: number): number | undefined => tl.list.find((b) => Math.abs(b.fire - v) <= SNAP_MS)?.fire;

/** The batch whose nerve is on screen at the clock `c` (fired and not yet over). */
export const firingAt = (tl: ReplayTimeline, c: number | null): string | null => (c === null ? null : (tl.list.find((b) => b.fire <= c && c < b.fire + NERVE_LIFE_MS)?.id ?? null));

/** The real time of day the clock stands at: the latest batch fired by `c`, before the first one the 24h window's compressed position. Never past `now`. */
export function realTimeAt(tl: ReplayTimeline, c: number, now: number): number {
	const last = tl.list.filter((b) => b.fire <= c).pop();
	if (last) return last.at;
	return Math.min(now, now - WINDOW_MS + (Math.max(0, c) / REPLAY_TOTAL_MS) * WINDOW_MS);
}

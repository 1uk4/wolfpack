// Replay as live nerves (pure): batches become pulses on a replay clock, so the replayer draws through the live KB nerve draw.
import type { Batch } from "./kb-replay";
import { KB_NERVE_GLOW_MS, KB_NERVE_MS, KB_PULSE_MS, kbNerveState, type KbPulse } from "./live/kb-life";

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
	for (const i of starts.map((_, j) => j).sort((a, b) => starts[a]! - starts[b]! || a - b)) {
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
			kind: c.action === "retire" ? "retire" : c.action === "create" ? "create" : "merge",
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

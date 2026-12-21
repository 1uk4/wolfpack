// The replayer panel's output, handed to the graph page (the panel is hosted away from the renderer): the static highlight of a hovered or selected batch
// (null restores the search highlight), and the nerve frame (pulses fired so far and the replay clock) that the live KB nerve draw plays.
import type { HighlightSetOut } from "./kb-replay";
import type { KbPulse } from "./live/kb-life";

export interface NerveFrame { pulses: readonly KbPulse[]; now: number; playing?: boolean }

function channel<T>() {
	let current: T | null = null;
	const listeners = new Set<(v: T | null) => void>();
	return {
		set(v: T | null): void { current = v; for (const l of [...listeners]) l(v); },
		get: (): T | null => current,
		subscribe(l: (v: T | null) => void): () => void { listeners.add(l); return () => { listeners.delete(l); }; },
	};
}

export const replayBus = channel<HighlightSetOut[]>();
export const nerveBus = channel<NerveFrame>();

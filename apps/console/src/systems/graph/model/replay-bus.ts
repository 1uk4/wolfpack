// The replayer panel's highlight, handed to the graph page's canvas (the panel is hosted away from the renderer). Null restores the search highlight.
import type { HighlightSetOut } from "./kb-replay";

type Sets = HighlightSetOut[] | null;
let current: Sets = null;
const listeners = new Set<(s: Sets) => void>();

export const replayBus = {
	set(s: Sets): void { current = s; for (const l of [...listeners]) l(s); },
	get: (): Sets => current,
	subscribe(l: (s: Sets) => void): () => void { listeners.add(l); return () => { listeners.delete(l); }; },
};

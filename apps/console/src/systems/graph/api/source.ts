import type { EventHub } from "../../../shared/events/hub";

/** The hub topic whose event (`graph.changed`) says the structure changed: refetch `GET /v1/graph`. */
export const GRAPH_TOPIC = "graph.changed";

export interface GraphSource<T = unknown> {
	/** The newest read, or null before the first answer. */
	get(): T | null;
	/** The last read failed (cleared by the next good read). */
	error(): unknown;
	subscribe(fn: () => void): () => void;
	/** Reads once and keeps the graph fresh: refetch on `graph.changed` and on resync. No timer. */
	start(): void;
	stop(): void;
}

/**
 * The graph on the SDK. One read in flight at a time: an event that arrives meanwhile asks for exactly one more read after it, so the
 * graph shown is never older than the last event and no stale cache is served.
 */
export function createGraphSource<T>(opts: { load: () => Promise<T>; hub: Pick<EventHub, "subscribe"> }): GraphSource<T> {
	let graph: T | null = null;
	let error: unknown = null;
	let inflight = false;
	let again = false;
	let stopped = true;
	let unsub: (() => void) | undefined;
	const fns = new Set<() => void>();
	const emit = () => { for (const f of [...fns]) f(); };

	async function refetch(): Promise<void> {
		if (stopped) return;
		if (inflight) { again = true; return; }
		inflight = true;
		try {
			const g = await opts.load();
			if (!stopped) { graph = g; error = null; emit(); }
		} catch (e) {
			if (!stopped) { error = e; emit(); }
		} finally {
			inflight = false;
		}
		if (again && !stopped) { again = false; await refetch(); }
	}

	return {
		get: () => graph,
		error: () => error,
		subscribe(fn) { fns.add(fn); return () => { fns.delete(fn); }; },
		start() {
			if (!stopped) return;
			stopped = false;
			unsub = opts.hub.subscribe(GRAPH_TOPIC, () => { void refetch(); }, { onResync: () => { void refetch(); } });
			void refetch();
		},
		stop() {
			stopped = true;
			again = false;
			unsub?.();
			unsub = undefined;
		},
	};
}

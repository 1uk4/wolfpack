// The connection state behind the banner (13-console.md §4): connecting (quiet), connected (quiet), reconnecting, unreachable since a time.
// Fed by the event hub's stream, by request failures and by the browser's online/offline events. Pure reducer plus a tiny store.

export type ConnectionState =
	| { status: "connecting" }
	| { status: "connected" }
	| { status: "reconnecting"; since: string }
	| { status: "unreachable"; since: string };

export type ConnectionEvent = { type: "ok" | "fail" | "offline" | "online"; at: number };

/** How long failures last before "Reconnecting" becomes "Unreachable since". An editable setting. */
export const DEFAULT_UNREACHABLE_AFTER_MS = 15_000;

export function nextConnection(state: ConnectionState, e: ConnectionEvent, unreachableAfterMs: number): ConnectionState {
	if (e.type === "ok") return state.status === "connected" ? state : { status: "connected" };
	if (e.type === "online") return state;
	if (state.status === "reconnecting" || state.status === "unreachable") {
		if (state.status === "unreachable" || e.at - Date.parse(state.since) < unreachableAfterMs) return state;
		return { status: "unreachable", since: state.since };
	}
	return { status: "reconnecting", since: new Date(e.at).toISOString() };
}

export interface ConnectionStore {
	get(): ConnectionState;
	subscribe(fn: () => void): () => void;
	report(type: ConnectionEvent["type"]): void;
}

export function createConnectionStore(opts: { unreachableAfterMs?: number; now?: () => number } = {}): ConnectionStore {
	const after = opts.unreachableAfterMs ?? DEFAULT_UNREACHABLE_AFTER_MS;
	const now = opts.now ?? Date.now;
	let state: ConnectionState = { status: "connecting" };
	const subs = new Set<() => void>();
	return {
		get: () => state,
		subscribe(fn) { subs.add(fn); return () => { subs.delete(fn); }; },
		report(type) {
			const next = nextConnection(state, { type, at: now() }, after);
			if (next === state) return;
			state = next;
			for (const f of [...subs]) f();
		},
	};
}

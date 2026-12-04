// Event bridge: applies each service's `events` table to the QueryClient. It listens on the runtime's event hub (the one SDK stream of the console,
// fanned out by topic), so it opens no connection of its own. A rule either names the query keys to invalidate or patches the cache itself.
// A burst of events becomes one invalidation per key (`debounceMs`); a `resync` invalidates every key a topic's rules name.
import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { EventHub, HubFrameEvent } from "../events";

export interface EventRule {
	/** Keys to invalidate for this event (prefix match, like `invalidateQueries`). */
	keys?: (ev: HubFrameEvent) => readonly QueryKey[];
	/** Writes into the cache directly (setQueryData) when the event carries the new value. Runs at once, not debounced. */
	patch?: (ev: HubFrameEvent, client: QueryClient) => void;
}

/** What a service exports as `events`: hub topic to rule. */
export type ServiceEvents = Readonly<Record<string, EventRule>>;

const RESYNC: HubFrameEvent = { type: "stream.resync" };

export function startEventBridge(hub: Pick<EventHub, "subscribe">, client: QueryClient, services: readonly ServiceEvents[], opts: { debounceMs?: number } = {}): () => void {
	const wait = opts.debounceMs ?? 300;
	const pending = new Map<string, QueryKey>();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const flush = (): void => {
		timer = undefined;
		const keys = [...pending.values()];
		pending.clear();
		for (const queryKey of keys) void client.invalidateQueries({ queryKey });
	};
	const invalidate = (keys: readonly QueryKey[]): void => {
		for (const k of keys) pending.set(JSON.stringify(k), k);
		if (pending.size === 0) return;
		if (wait <= 0) { flush(); return; }
		if (timer === undefined) timer = setTimeout(flush, wait);
	};
	const off: (() => void)[] = [];
	for (const events of services) {
		for (const [topic, rule] of Object.entries(events)) {
			off.push(hub.subscribe(topic, (ev) => {
				rule.patch?.(ev, client);
				if (rule.keys) invalidate(rule.keys(ev));
			}, { onResync: () => { if (rule.keys) invalidate(rule.keys(RESYNC)); } }));
		}
	}
	return () => {
		for (const f of off) f();
		if (timer !== undefined) clearTimeout(timer);
		pending.clear();
	};
}

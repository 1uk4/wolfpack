// Event bridge: applies each service's `events` table to the QueryClient. It listens on the runtime's event hub (the one SDK stream of the console,
// fanned out by topic), so it opens no connection of its own. A rule either names the query keys to invalidate or patches the cache itself.
// A burst of events becomes one invalidation per key, debounced per service (`debounceMs`); a `resync` invalidates every key a topic's rules name.
import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { EventHub, HubFrameEvent } from "../events";

export interface EventRule {
  /** Keys to invalidate for this event (prefix match, like `invalidateQueries`). Name the narrowest keys the event can change. */
  keys?: (ev: HubFrameEvent, client?: QueryClient) => readonly QueryKey[];
  /** Writes into the cache directly (setQueryData) when the event carries the new value. Runs at once, not debounced. */
  patch?: (ev: HubFrameEvent, client: QueryClient) => void;
}

/** What a service exports as `events`. */
export interface ServiceEvents {
  /** A burst of events becomes one refetch after this many ms. Default 300. */
  debounceMs?: number;
  /** Hub topic to rule. */
  topics: Readonly<Record<string, EventRule>>;
}

const RESYNC: HubFrameEvent = { type: "stream.resync" };
const DEFAULT_DEBOUNCE_MS = 300;

/** `opts.debounceMs` overrides every service's own value (a test passes 0). */
export function startEventBridge(
  hub: Pick<EventHub, "subscribe">,
  client: QueryClient,
  services: readonly ServiceEvents[],
  opts: { debounceMs?: number } = {},
): () => void {
  const off: (() => void)[] = [];
  const stops: (() => void)[] = [];
  for (const service of services) {
    const wait = opts.debounceMs ?? service.debounceMs ?? DEFAULT_DEBOUNCE_MS;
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
      if (wait <= 0) {
        flush();
        return;
      }
      if (timer === undefined) timer = setTimeout(flush, wait);
    };
    stops.push(() => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      pending.clear();
    });
    for (const [topic, rule] of Object.entries(service.topics)) {
      off.push(
        hub.subscribe(
          topic,
          (ev) => {
            rule.patch?.(ev, client);
            if (rule.keys) invalidate(rule.keys(ev, client));
          },
          {
            onResync: () => {
              if (rule.keys) invalidate(rule.keys(RESYNC, client));
            },
          },
        ),
      );
    }
  }
  return () => {
    for (const f of off) f();
    for (const f of stops) f();
  };
}

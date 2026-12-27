"use client";
// Mounts the data layer once per runtime: the QueryClient, the device cache and the event bridge. The app wraps its shell in this (shared/app/app.tsx).
// The cache is scoped to the hub and the pairing (`identity`). When the console is not paired (an unpair, a revoked token, a 401 repair) or the
// pairing changes, the in-memory cache and the stored copy are dropped, and so is
// what registered with cache-drop.ts.
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { EventHub } from "../events";
import { cacheDropped } from "./cache-drop";
import { startEventBridge } from "./event-bridge";
import { createQueryClient } from "./query-client";
import { idbKeyValue, startPersist, type KeyValue } from "./persist";
import { SERVICE_EVENTS } from "./services";

export interface DataProviderProps {
  hub: EventHub;
  hubOrigin: string;
  /** The pairing id (shared/query/identity.ts); part of the cache buster. */
  identity: string;
  /** False while no valid pairing exists: nothing is kept, and what is held is dropped. */
  paired: boolean;
  children: ReactNode;
  /** Test seams: a client the test owns, in-memory storage, a fixed event debounce and persist throttle. */
  client?: QueryClient;
  storage?: KeyValue;
  debounceMs?: number;
  throttleMs?: number;
}

export function DataProvider({ hub, hubOrigin, identity, paired, client: given, storage, debounceMs, throttleMs, children }: DataProviderProps): ReactNode {
  const [client] = useState(() => given ?? createQueryClient());
  const [store] = useState(() => storage ?? idbKeyValue());
  // A client this provider made goes with it: in-flight reads are cancelled and no retry timer outlives the mount. A given client belongs to its owner.
  useEffect(
    () =>
      given
        ? undefined
        : () => {
            void client.cancelQueries();
            client.clear();
          },
    [client, given],
  );
  useEffect(() => startEventBridge(hub, client, SERVICE_EVENTS, debounceMs === undefined ? {} : { debounceMs }), [hub, client, debounceMs]);
  const last = useRef({ identity, paired });
  useEffect(() => {
    if (!paired) {
      // Dropped on the way out of a pairing: the in-memory answers and the stored copy.
      client.clear();
      cacheDropped();
      void startPersist(client, { hubOrigin, identity, storage: store, throttleMs: 0 }).remove();
      last.current = { identity, paired };
      return;
    }
    if (last.current.identity !== identity) {
      client.clear();
      cacheDropped();
    }
    last.current = { identity, paired };
    const p = startPersist(client, { hubOrigin, identity, storage: store, ...(throttleMs === undefined ? {} : { throttleMs }) });
    return p.stop;
  }, [client, store, hubOrigin, identity, paired, throttleMs]);
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

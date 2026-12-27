// The device copy of the query cache: an IndexedDB persister that gives read-only offline. It carries only the queries that opt in with
// `meta: { persist: true }`. Local device state that is not hub data (composer drafts, the prefs cache) lives in `shared/app/device-store.ts`.
import { PROTOCOL_VERSION } from "@wolfpack/protocol";
import type { QueryClient } from "@tanstack/react-query";
import { persistQueryClientRestore, persistQueryClientSubscribe, type PersistedClient, type Persister } from "@tanstack/query-persist-client-core";

export const PERSIST_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/**
 * How long a persisted query stays in memory with no view on it. Not the max age: 30 days is over the 2^31 ms limit of setTimeout, so React Query's
 * collector would fire at once. Infinity means never collected; the max age still decides what is restored from the device.
 */
export const PERSIST_GC_TIME = Infinity;
/**
 * The version of the persisted shapes. BUMP IT whenever a persisted query's answer type changes (a field added, renamed or removed), so the
 * stored cache of the old shape is dropped at restore instead of being read as the new one. The protocol version covers the wire only.
 */
export const CACHE_SCHEMA = 1;
const DB_NAME = "wolfpack-console-queries";
const STORE = "cache";
const KEY = "client";
const DEFAULT_THROTTLE_MS = 1000;

/**
 * The buster: persisted shapes, protocol version, hub, and who is paired. `identity` is the pairing id the console made at pair time (never the
 * token), so another person on the same browser and hub never reads this cache.
 */
export function cacheBuster(hubOrigin: string, identity: string): string {
  return `s${CACHE_SCHEMA}|v${PROTOCOL_VERSION}|${hubOrigin}|${identity}`;
}

/** A persister over any key-value store with async get/set/delete (IndexedDB below, a Map in a test). */
export interface KeyValue {
  get(k: string): Promise<unknown>;
  set(k: string, v: unknown): Promise<void>;
  delete(k: string): Promise<void>;
}

/** Saves at most once per `throttleMs` (trailing), so a burst of cache events is one write. */
export function persisterOn(kv: KeyValue, throttleMs: number = DEFAULT_THROTTLE_MS): Persister {
  let latest: PersistedClient | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const write = (): void => {
    timer = undefined;
    if (latest) void kv.set(KEY, latest).catch(() => undefined);
    latest = undefined;
  };
  return {
    persistClient: (c: PersistedClient) => {
      latest = c;
      if (throttleMs <= 0) {
        write();
        return;
      }
      if (timer === undefined) timer = setTimeout(write, throttleMs);
    },
    restoreClient: async () => (await kv.get(KEY).catch(() => undefined)) as PersistedClient | undefined,
    removeClient: async () => {
      latest = undefined;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      await kv.delete(KEY).catch(() => undefined);
    },
  };
}

export function memoryKeyValue(): KeyValue {
  const m = new Map<string, unknown>();
  return {
    get: async (k) => m.get(k),
    set: async (k, v) => {
      m.set(k, v);
    },
    delete: async (k) => {
      m.delete(k);
    },
  };
}

/** Resolves when the request succeeds. */
const wrap = <T>(req: IDBRequest<T>): Promise<T> =>
  new Promise((res, rej) => {
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
/** A write is done when its transaction completes, not when the request is queued. */
const done = (tx: IDBTransaction): Promise<void> =>
  new Promise((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error);
  });

/**
 * IndexedDB. With none, or after any failed operation (a throwing factory, a failed open, a failed read or write: private mode, quota),
 * it is a memory store for good, so the console runs without an offline copy and never retries a broken database.
 */
export function idbKeyValue(factory: IDBFactory | undefined = globalThis.indexedDB): KeyValue {
  if (!factory) return memoryKeyValue();
  const fallback = memoryKeyValue();
  let broken = false;
  let open: Promise<IDBDatabase>;
  try {
    open = new Promise<IDBDatabase>((res, rej) => {
      const r = factory.open(DB_NAME, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  } catch {
    return fallback;
  }
  open.catch(() => {
    broken = true;
  });
  const run = async (mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest, fb: () => Promise<unknown>): Promise<unknown> => {
    if (broken) return fb();
    try {
      const tx = (await open).transaction(STORE, mode);
      const finished = mode === "readwrite" ? done(tx) : Promise.resolve();
      const out = await wrap(f(tx.objectStore(STORE)));
      await finished;
      return out;
    } catch {
      broken = true;
      return fb();
    }
  };
  return {
    get: (k) =>
      run(
        "readonly",
        (s) => s.get(k),
        () => fallback.get(k),
      ),
    set: (k, v) =>
      run(
        "readwrite",
        (s) => s.put(v, k),
        () => fallback.set(k, v),
      ).then(() => undefined),
    delete: (k) =>
      run(
        "readwrite",
        (s) => s.delete(k),
        () => fallback.delete(k),
      ).then(() => undefined),
  };
}

/** Only queries that say `meta: { persist: true }` are stored. A long or private document (a work item's body) never says it. */
export const shouldPersist = (q: { meta?: Record<string, unknown> | undefined; state: { status: string } }): boolean =>
  q.meta?.["persist"] === true && q.state.status === "success";

export interface PersistHandle {
  /** The restore finished (and saving started, unless `stop` ran first). */
  ready: Promise<void>;
  /** Stops saving. Safe before the restore resolves: saving then never starts. */
  stop: () => void;
  /** Drops the stored copy (an unpair or a repair). */
  remove: () => Promise<void>;
}

/**
 * Restores the stored cache into `client` (dropped when the buster or the age does not match), then keeps saving. Restored queries are never collected from memory (a restored query with the default gcTime would be collected after 5 minutes and then deleted from the device on the next save).
 */
export function startPersist(
  client: QueryClient,
  opts: { hubOrigin: string; identity: string; storage?: KeyValue; maxAge?: number; throttleMs?: number },
): PersistHandle {
  const persister = persisterOn(opts.storage ?? idbKeyValue(), opts.throttleMs);
  const maxAge = opts.maxAge ?? PERSIST_MAX_AGE_MS;
  const options = {
    queryClient: client,
    persister,
    maxAge,
    buster: cacheBuster(opts.hubOrigin, opts.identity),
    dehydrateOptions: { shouldDehydrateQuery: shouldPersist },
    hydrateOptions: { defaultOptions: { queries: { gcTime: PERSIST_GC_TIME } } },
  };
  let cancelled = false;
  let unsubscribe: (() => void) | undefined;
  // Saves only after the restore, so an empty cache never overwrites the stored one first.
  const ready = persistQueryClientRestore(options).then(() => {
    if (!cancelled) unsubscribe = persistQueryClientSubscribe(options);
  });
  return {
    ready,
    stop: () => {
      cancelled = true;
      unsubscribe?.();
      unsubscribe = undefined;
    },
    remove: async () => {
      await persister.removeClient();
    },
  };
}

// Prefs helpers for the browser entry (F16-3): typed read/write over GET/PUT /v1/prefs/:key with a device cache.
// Read: hub first, refreshes the cache; when the hub is unreachable (no answer, timeout, 502/503/504) the cached copy comes back marked `cached`.
// Write: refused offline (PrefsOfflineError), never queued. A value over the hub's per-key cap is refused before sending (PrefTooLargeError).
import { V1ClientError } from "./transport/errors.js";
import type { V1Api } from "./routes/client.js";

/** The hub's per-key cap (packages/hubd/src/services/settings/prefs.ts MAX_PREF_BYTES), in serialized UTF-8 bytes. */
export const MAX_PREF_BYTES = 32 * 1024;

export interface CachedPref {
  value: unknown;
  /** ISO time the hub last confirmed this value. */ asOf: string;
}

/** Where the device keeps its copy. Async so an IndexedDB store can slot in (F16-7). */
export interface PrefsCache {
  get(key: string): Promise<CachedPref | undefined>;
  set(key: string, entry: CachedPref): Promise<void>;
}

export interface PrefRead<T> {
  value: T | null;
  /** True when the hub was unreachable and this is the device copy. */ cached: boolean;
  /** ISO time the hub last confirmed this value. */ asOf: string;
}

export class PrefTooLargeError extends Error {
  constructor(
    readonly key: string,
    readonly bytes: number,
    readonly capBytes: number = MAX_PREF_BYTES,
  ) {
    super(`pref "${key}" is too large (${bytes} bytes; the cap is ${capBytes} bytes per key)`);
    this.name = "PrefTooLargeError";
  }
}

export class PrefsOfflineError extends Error {
  constructor(readonly key: string) {
    super(`cannot save "${key}": the hub is unreachable and settings are never queued; try again when connected`);
    this.name = "PrefsOfflineError";
  }
}

export interface Prefs {
  /** Reads a key. `value` is null when nothing is stored. Throws on a hub answer that is not "unreachable" (4xx, bad shape), and when offline with no cached copy. */
  read<T = unknown>(key: string): Promise<PrefRead<T>>;
  /** Writes a key. Throws PrefTooLargeError over the cap, PrefsOfflineError when the hub is unreachable. */
  write(key: string, value: unknown): Promise<void>;
}

type StorageLike = { getItem(k: string): string | null; setItem(k: string, v: string): void };
const CACHE_PREFIX = "wolfpack.prefs.";

export function memoryPrefsCache(): PrefsCache {
  const m = new Map<string, CachedPref>();
  return {
    get: async (k) => m.get(k),
    set: async (k, e) => {
      m.set(k, e);
    },
  };
}

export function storagePrefsCache(storage: StorageLike): PrefsCache {
  return {
    async get(key) {
      try {
        const raw = storage.getItem(CACHE_PREFIX + key);
        if (raw === null) return undefined;
        const p = JSON.parse(raw) as Partial<CachedPref>;
        return typeof p.asOf === "string" ? { value: p.value, asOf: p.asOf } : undefined;
      } catch {
        return undefined;
      }
    },
    async set(key, entry) {
      try {
        storage.setItem(CACHE_PREFIX + key, JSON.stringify(entry));
      } catch {
        /* quota: keep going uncached */
      }
    },
  };
}

/** localStorage when the page has one, otherwise memory. */
export function defaultPrefsCache(): PrefsCache {
  const ls = (globalThis as { localStorage?: StorageLike }).localStorage;
  if (ls) {
    try {
      ls.getItem(CACHE_PREFIX);
      return storagePrefsCache(ls);
    } catch {
      /* blocked */
    }
  }
  return memoryPrefsCache();
}

/** True when the hub did not answer (no answer, timeout, 502/503/504): a saved copy may stand in. Any other error is the hub speaking and must be shown. */
export function isHubUnreachable(e: unknown): boolean {
  if (e instanceof V1ClientError) return e.code === "timeout" || e.status === 502 || e.status === 503 || e.status === 504;
  // fetch itself failed (a TypeError in browsers) or was aborted / timed out; any other error is a bug to surface, not an offline hub
  // (by name too: the V1 client lets fetch's own rejection through untouched, and a TypeError from another realm is not instanceof ours)
  const name = (e as { name?: unknown } | null)?.name;
  return e instanceof TypeError || name === "TypeError" || name === "AbortError" || name === "TimeoutError";
}

function tooLarge(e: unknown): boolean {
  return e instanceof V1ClientError && (e.status === 413 || /too large/i.test(e.message));
}

export function createPrefs(api: V1Api, cache: PrefsCache = defaultPrefsCache(), now: () => Date = () => new Date()): Prefs {
  return {
    async read<T>(key: string): Promise<PrefRead<T>> {
      try {
        const res = await api.prefs.get({ path: { key } });
        const asOf = now().toISOString();
        await cache.set(key, { value: res.value, asOf });
        return { value: res.value as T | null, cached: false, asOf };
      } catch (e) {
        if (!isHubUnreachable(e)) throw e;
        const hit = await cache.get(key);
        if (!hit) throw e;
        return { value: hit.value as T | null, cached: true, asOf: hit.asOf };
      }
    },
    async write(key, value) {
      const text = JSON.stringify(value);
      if (text === undefined) throw new V1ClientError("invalid_local", `pref "${key}" must be a JSON value`);
      const bytes = new TextEncoder().encode(text).length;
      if (bytes > MAX_PREF_BYTES) throw new PrefTooLargeError(key, bytes);
      try {
        await api.prefs.put({ path: { key }, body: { value } });
      } catch (e) {
        if (tooLarge(e)) throw new PrefTooLargeError(key, bytes);
        if (isHubUnreachable(e)) throw new PrefsOfflineError(key);
        throw e;
      }
      await cache.set(key, { value, asOf: now().toISOString() });
    },
  };
}

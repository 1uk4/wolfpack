// The device store: what this device keeps that is not a cached hub read. Two things stay here: unsent composer drafts (never evicted, never sent to the hub
// later) and the SDK's prefs device cache. Hub data a view shows (lists, details) is persisted by the query persister (shared/query/persist.ts), not here.
// Lifetime and size are settings (defaults below). Drafts are local entries that are never evicted.

export interface Snapshot<T = unknown> {
  key: string;
  value: T;
  /** ISO time the hub last confirmed the value. */ asOf: string;
}

/** The raw key-value layer. IndexedDB in the browser, a Map in tests. */
export interface SnapshotBackend {
  get(key: string): Promise<StoredEntry | undefined>;
  set(key: string, entry: StoredEntry): Promise<void>;
  delete(key: string): Promise<void>;
  entries(): Promise<Array<[string, StoredEntry]>>;
}
export interface StoredEntry {
  value: unknown;
  asOf: string;
  storedAt: number;
}

export interface SnapshotSettings {
  /** Entries older than this are dropped on read. Default 30 days. */
  maxAgeMs: number;
  /** Oldest non-draft entries go first past this count. Default 200. */
  maxEntries: number;
  now: () => number;
}
export const DEFAULT_SNAPSHOT_SETTINGS = { maxAgeMs: 30 * 24 * 3600 * 1000, maxEntries: 200 } as const;

export interface SnapshotStore {
  get<T = unknown>(key: string): Promise<Snapshot<T> | undefined>;
  put(key: string, value: unknown, asOf?: string): Promise<void>;
  delete(key: string): Promise<void>;
}

const DRAFT_PREFIX = "draft:";

export function memoryBackend(): SnapshotBackend {
  const m = new Map<string, StoredEntry>();
  return {
    get: async (k) => m.get(k),
    set: async (k, e) => {
      m.set(k, e);
    },
    delete: async (k) => {
      m.delete(k);
    },
    entries: async () => [...m.entries()],
  };
}

export function createSnapshotStore(backend: SnapshotBackend, s: Partial<SnapshotSettings> = {}): SnapshotStore {
  const maxAge = s.maxAgeMs ?? DEFAULT_SNAPSHOT_SETTINGS.maxAgeMs;
  const maxEntries = s.maxEntries ?? DEFAULT_SNAPSHOT_SETTINGS.maxEntries;
  const now = s.now ?? Date.now;
  return {
    async get<T>(key: string) {
      const e = await backend.get(key);
      if (!e) return undefined;
      if (!key.startsWith(DRAFT_PREFIX) && now() - e.storedAt > maxAge) {
        await backend.delete(key);
        return undefined;
      }
      return { key, value: e.value as T, asOf: e.asOf };
    },
    async put(key, value, asOf) {
      const t = now();
      await backend.set(key, { value, asOf: asOf ?? new Date(t).toISOString(), storedAt: t });
      const all = (await backend.entries()).filter(([k]) => !k.startsWith(DRAFT_PREFIX));
      const over = all.length - maxEntries;
      if (over > 0) {
        all.sort((a, b) => a[1].storedAt - b[1].storedAt);
        for (const [k] of all.slice(0, over)) await backend.delete(k);
      }
    },
    delete: (key) => backend.delete(key),
  };
}

/** The SDK's prefs device cache on top of the snapshot store (`createBrowserClient({ prefsCache })`). */
export function snapshotPrefsCache(store: SnapshotStore): {
  get(key: string): Promise<{ value: unknown; asOf: string } | undefined>;
  set(key: string, entry: { value: unknown; asOf: string }): Promise<void>;
} {
  return {
    async get(key) {
      const s = await store.get(`pref:${key}`);
      return s ? { value: s.value, asOf: s.asOf } : undefined;
    },
    async set(key, entry) {
      await store.put(`pref:${key}`, entry.value, entry.asOf);
    },
  };
}

/** Unsent composer drafts per thread. Local to this device, kept while offline, never queued to the hub. */
export function createDrafts(store: SnapshotStore) {
  return {
    async get(id: string): Promise<string | undefined> {
      const s = await store.get<string>(`${DRAFT_PREFIX}${id}`);
      return s?.value;
    },
    set: (id: string, text: string) => store.put(`${DRAFT_PREFIX}${id}`, text),
    clear: (id: string) => store.delete(`${DRAFT_PREFIX}${id}`),
  };
}

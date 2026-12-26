// The IndexedDB layer under the snapshot store: thin glue over one object store, no logic (the logic is tested through memoryBackend).
// No IndexedDB or a failed open (private mode) means memory for good, so the console still runs without offline copies;
// one failing read or write falls back for that call only.
import { memoryBackend, type SnapshotBackend, type StoredEntry } from "./device-store";

const DB_NAME = "wolfpack-console";
const STORE = "snapshots";

function wrap<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((res, rej) => {
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}

export function idbBackend(factory: IDBFactory | undefined = globalThis.indexedDB): SnapshotBackend {
  if (!factory) return memoryBackend();
  const fallback = memoryBackend();
  let broken = false;
  const open = new Promise<IDBDatabase>((res, rej) => {
    const r = factory.open(DB_NAME, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  open.catch(() => {
    broken = true;
  });
  const store = async (mode: IDBTransactionMode) => (await open).transaction(STORE, mode).objectStore(STORE);
  return {
    async get(k) {
      if (broken) return fallback.get(k);
      try {
        return (await wrap(await store("readonly").then((s) => s.get(k)))) as StoredEntry | undefined;
      } catch {
        return fallback.get(k);
      }
    },
    async set(k, e) {
      if (broken) return fallback.set(k, e);
      try {
        await wrap(await store("readwrite").then((s) => s.put(e, k)));
      } catch {
        await fallback.set(k, e);
      }
    },
    async delete(k) {
      if (broken) return fallback.delete(k);
      try {
        await wrap(await store("readwrite").then((s) => s.delete(k)));
      } catch {
        await fallback.delete(k);
      }
    },
    async entries() {
      if (broken) return fallback.entries();
      try {
        const s = await store("readonly");
        const [keys, vals] = await Promise.all([wrap(s.getAllKeys()), wrap(s.getAll())]);
        return keys.map((k, i) => [String(k), vals[i] as StoredEntry] as [string, StoredEntry]);
      } catch {
        return fallback.entries();
      }
    },
  };
}

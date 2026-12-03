// The IndexedDB layer under the snapshot store: thin glue over one object store, no logic (the logic is tested through memoryBackend).
// Any failure (private mode, no IndexedDB) falls back to memory so the console still runs, just without offline copies.
import { memoryBackend, type SnapshotBackend, type StoredEntry } from "./snapshots";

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
	open.catch(() => { broken = true; });
	const store = async (mode: IDBTransactionMode) => (await open).transaction(STORE, mode).objectStore(STORE);
	return {
		async get(k) {
			if (broken) return fallback.get(k);
			try { return (await wrap(await store("readonly").then((s) => s.get(k)))) as StoredEntry | undefined; } catch { broken = true; return fallback.get(k); }
		},
		async set(k, e) {
			if (broken) return fallback.set(k, e);
			try { await wrap(await store("readwrite").then((s) => s.put(e, k))); } catch { broken = true; await fallback.set(k, e); }
		},
		async delete(k) {
			if (broken) return fallback.delete(k);
			try { await wrap(await store("readwrite").then((s) => s.delete(k))); } catch { broken = true; await fallback.delete(k); }
		},
		async entries() {
			if (broken) return fallback.entries();
			try {
				const s = await store("readonly");
				const [keys, vals] = await Promise.all([wrap(s.getAllKeys()), wrap(s.getAll())]);
				return keys.map((k, i) => [String(k), vals[i] as StoredEntry] as [string, StoredEntry]);
			} catch { broken = true; return fallback.entries(); }
		},
	};
}

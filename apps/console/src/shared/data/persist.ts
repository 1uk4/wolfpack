// The device copy of the query cache: an IndexedDB persister that gives read-only offline. It replaces `shared/app/snapshots.ts` in B2
// (until then both exist; this one only carries queries that opt in with `meta: { persist: true }`).
// The buster is the protocol version plus the hub origin: a new protocol version or another hub drops the stored cache on restore.
import { PROTOCOL_VERSION } from "@wolfpack/protocol";
import type { QueryClient } from "@tanstack/react-query";
import { persistQueryClientRestore, persistQueryClientSubscribe, type PersistedClient, type Persister } from "@tanstack/query-persist-client-core";

export const PERSIST_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const DB_NAME = "wolfpack-console-queries";
const STORE = "cache";
const KEY = "client";

export function cacheBuster(hubOrigin: string): string {
	return `v${PROTOCOL_VERSION}|${hubOrigin}`;
}

/** A persister over any key-value store with async get/set/delete (IndexedDB below, a Map in a test). */
export interface KeyValue { get(k: string): Promise<unknown>; set(k: string, v: unknown): Promise<void>; delete(k: string): Promise<void> }

export function persisterOn(kv: KeyValue): Persister {
	return {
		persistClient: (c: PersistedClient) => kv.set(KEY, c).catch(() => undefined),
		restoreClient: async () => (await kv.get(KEY).catch(() => undefined)) as PersistedClient | undefined,
		removeClient: () => kv.delete(KEY).catch(() => undefined),
	};
}

export function memoryKeyValue(): KeyValue {
	const m = new Map<string, unknown>();
	return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } };
}

const wrap = <T,>(req: IDBRequest<T>): Promise<T> => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });

/** IndexedDB; with none (or a failed open: private mode) it is a memory store, so the console runs without an offline copy. */
export function idbKeyValue(factory: IDBFactory | undefined = globalThis.indexedDB): KeyValue {
	if (!factory) return memoryKeyValue();
	const fallback = memoryKeyValue();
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
		async get(k) { if (broken) return fallback.get(k); try { return await wrap((await store("readonly")).get(k)); } catch { return fallback.get(k); } },
		async set(k, v) { if (broken) return fallback.set(k, v); try { await wrap((await store("readwrite")).put(v, k)); } catch { await fallback.set(k, v); } },
		async delete(k) { if (broken) return fallback.delete(k); try { await wrap((await store("readwrite")).delete(k)); } catch { await fallback.delete(k); } },
	};
}

/** Only queries that say `meta: { persist: true }` are stored. A long or private document (a work item's body) never says it. */
export const shouldPersist = (q: { meta?: Record<string, unknown> | undefined; state: { status: string } }): boolean => q.meta?.["persist"] === true && q.state.status === "success";

/**
 * Restores the stored cache into `client` (dropped when the buster or the age does not match), then keeps saving.
 * Returns `ready` (the restore finished) and `stop`.
 */
export function startPersist(client: QueryClient, opts: { hubOrigin: string; storage?: KeyValue; maxAge?: number }): { ready: Promise<void>; stop: () => void } {
	const persister = persisterOn(opts.storage ?? idbKeyValue());
	const options = {
		queryClient: client,
		persister,
		maxAge: opts.maxAge ?? PERSIST_MAX_AGE_MS,
		buster: cacheBuster(opts.hubOrigin),
		dehydrateOptions: { shouldDehydrateQuery: shouldPersist },
	};
	const ready = persistQueryClientRestore(options);
	// Saves only after the restore, so an empty cache never overwrites the stored one first.
	let stop = (): void => undefined;
	const started = ready.then(() => { stop = persistQueryClientSubscribe(options); });
	return { ready: started, stop: () => stop() };
}

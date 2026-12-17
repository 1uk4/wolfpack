"use client";
// Workspaces' hooks: data for the page, plus the live event stream that keeps change sets current.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createLiveHub } from "../../core/workspaces/live-hub";
import { createWorkspaceStore, type StoreSet } from "../../core/workspaces/events-store";
import { useRuntime } from "../../shared/app/app";
import { demoBackend, isOffline, realBackend, type Backend } from "./service";

const subHash = (fn: () => void) => {
	window.addEventListener("hashchange", fn);
	return () => window.removeEventListener("hashchange", fn);
};
/** Demo mode is on only for `#/workspaces?demo=1`. */
export function useDemo(): boolean {
	return useSyncExternalStore(subHash, () => /[?&]demo=1\b/.test(window.location.hash), () => false);
}
export function useBackend(): Backend {
	const api = useRuntime().client.api;
	const demo = useDemo();
	return useMemo(() => (demo ? demoBackend() : realBackend(api)), [api, demo]);
}

const hubs = new WeakMap<Backend, ReturnType<typeof createLiveHub>>();
/** One live hub per backend: every hook on the page and in the thread panel shares one stream per wolf. */
function hubOf(b: Backend) {
	let h = hubs.get(b);
	if (!h) {
		h = createLiveHub({ open: (wolf, signal) => b.events(wolf, signal), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (t) => clearTimeout(t as ReturnType<typeof setTimeout>) });
		hubs.set(b, h);
	}
	return h;
}

export interface Loaded<T> { data: T | undefined; error: (Error & { status?: number }) | null; loading: boolean; offline: boolean; refresh: () => void }
/** One async read, re-run when `deps` change or `refresh` is called; an aborted run never lands. */
export function useLoad<T>(run: ((signal: AbortSignal) => Promise<T>) | null, deps: readonly unknown[]): Loaded<T> {
	const [s, setS] = useState<{ data?: T; error: Error | null; loading: boolean }>({ error: null, loading: run !== null });
	const [n, setN] = useState(0);
	const ref = useRef(run);
	ref.current = run;
	useEffect(() => {
		const go = ref.current;
		if (!go) return setS({ error: null, loading: false });
		const ac = new AbortController();
		setS((p) => ({ ...(p.data !== undefined ? { data: p.data } : {}), error: null, loading: true }));
		go(ac.signal).then(
			(data) => !ac.signal.aborted && setS({ data, error: null, loading: false }),
			(e: unknown) => !ac.signal.aborted && setS({ error: e instanceof Error ? e : new Error(String(e)), loading: false }),
		);
		return () => ac.abort();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [...deps, n, run === null]);
	return { data: s.data, error: s.error, loading: s.loading, offline: isOffline(s.error), refresh: useCallback(() => setN((x) => x + 1), []) };
}

/** The change sets of every thread of a wolf, kept live by core/workspaces/events-store: a change event refetches that set only, resync refetches all. */
export function useWolfChanges(b: Backend, wolf: string | null, threadIds: readonly string[]): { sets: StoreSet[]; treeStamp: number; liveAt: number; loading: boolean; error: Error | null; offline: boolean; refresh: () => void } {
	const ids = useRef(threadIds);
	ids.current = threadIds;
	const key = threadIds.join(",");
	const [status, setStatus] = useState<{ loading: boolean; error: Error | null }>({ loading: true, error: null });
	const [liveAt, setLiveAt] = useState(0);
	const [n, setN] = useState(0);
	const store = useMemo(
		() =>
			createWorkspaceStore({
				fetchSet: (id, threadId) => b.changeSet(wolf ?? "", threadId, id),
				fetchAll: async () => (await Promise.all(ids.current.map((id) => b.changes(wolf ?? "", id)))).flat(),
			}),
		[b, wolf],
	);
	const state = useSyncExternalStore(store.subscribe, store.get, store.get);
	useEffect(() => {
		if (!wolf) return;
		let gone = false;
		setStatus({ loading: true, error: null });
		store.refetchAll().then(
			() => !gone && setStatus({ loading: false, error: null }),
			(e: unknown) => !gone && setStatus({ loading: false, error: e instanceof Error ? e : new Error(String(e)) }),
		);
		return () => void (gone = true);
	}, [store, wolf, key, n]);
	useEffect(() => {
		if (!wolf) return;
		return hubOf(b).subscribe(wolf, (e) => {
			void store.handle(e).then(() => { if (e.type === "workspace.change") setLiveAt(Date.now()); }, () => { /* a refetch failed: the next frame or poll retries */ });
		});
	}, [b, store, wolf, n]);
	const sets = useMemo(() => Object.values(state.sets).filter((s) => ids.current.includes(s.threadId)), [state, key]);
	return { sets, treeStamp: state.treeStamp, liveAt, ...status, offline: isOffline(status.error), refresh: useCallback(() => setN((x) => x + 1), []) };
}

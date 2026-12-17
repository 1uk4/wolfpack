"use client";
// Workspaces' hooks: data for the page, plus the live event stream that keeps change sets current.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useRuntime } from "../../shared/app/app";
import { useServiceQuery, type QueryShape } from "../../shared/query/hooks";
import { queries, type MachineRow } from "./service";
import { createWorkspaceStore, type StoreSet } from "../../core/workspaces/events-store";

export function useMachines(): QueryShape<MachineRow[]> {
	return useServiceQuery(queries.machines(useRuntime().client.api));
}
export function useTree(wolf: string | null, root: string | null): QueryShape<Record<string, unknown>> {
	const api = useRuntime().client.api;
	return useServiceQuery(wolf && root ? queries.tree(api, wolf, root) : null);
}
export function useDiff(wolf: string | null, setId: string | null, path: string | null): QueryShape<string> {
	const api = useRuntime().client.api;
	return useServiceQuery(wolf && setId && path ? queries.diff(api, wolf, setId, path) : null);
}
export function useFileFetcher(wolf: string, root: string) {
	const api = useRuntime().client.api;
	return (path: string) => api.workspaceApi.file({ path: { name: wolf }, query: { root, path } });
}

/** The change sets of every thread of a wolf, kept live by core/workspaces/events-store: a change event refetches that set only, resync refetches all. */
export function useWolfChanges(wolf: string | null, threadIds: readonly string[]): { sets: StoreSet[]; treeStamp: number; loading: boolean; error: Error | null; offline: boolean } {
	const api = useRuntime().client.api;
	const ids = useRef(threadIds);
	ids.current = threadIds;
	const key = threadIds.join(",");
	const [status, setStatus] = useState<{ loading: boolean; error: Error | null }>({ loading: true, error: null });
	const store = useMemo(
		() =>
			createWorkspaceStore({
				fetchSet: async (id, threadId) => (await api.workspaceApi.changeSet({ path: { id: threadId, setId: id } })).set as unknown as StoreSet,
				fetchAll: async () => (await Promise.all(ids.current.map((id) => api.workspaceApi.changes({ path: { id } })))).flatMap((r) => r.sets as unknown as StoreSet[]),
			}),
		[api],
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
	}, [store, wolf, key]);
	useEffect(() => {
		if (!wolf) return;
		const ac = new AbortController();
		void (async () => {
			try {
				for await (const e of api.workspaceApi.events({ path: { name: wolf } }, { signal: ac.signal })) await store.handle(e);
			} catch {
				// Stream ended or refused (hub offline): the sets keep what they have; a reload retries.
			}
		})();
		return () => ac.abort();
	}, [api, store, wolf]);
	const sets = useMemo(() => Object.values(state.sets).filter((s) => ids.current.includes(s.threadId)), [state, key]);
	return { sets, treeStamp: state.treeStamp, ...status, offline: (status.error as { status?: number } | null)?.status === 503 };
}

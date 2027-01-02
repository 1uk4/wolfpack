"use client";
// Frame hooks any system may use. Parameters only: nothing here reads the route.
import type { AnyThreadSummary, ModelRow } from "@wolfpack/protocol";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { useRuntime } from "../app/app";
import { keys, mutations, queries, type FeatureChildren } from "./frame-service";
import { useServiceMutation, useServiceQuery, type QueryShape } from "./hooks";

/** One wolf's threads (every wolf's when `wolf` is omitted), each with its `status`; refreshed on thread events. */
export function useWolfThreads(wolf?: string): QueryShape<AnyThreadSummary[]> {
  return useServiceQuery(queries.wolfThreads(useRuntime().client.api, wolf));
}

/** The ids of a feature's child work items; empty until loaded or with no feature. */
export function useFeatureChildIds(feature?: string): FeatureChildren {
  const api = useRuntime().client.api;
  const q = useServiceQuery(feature ? queries.featureChildIds(api, feature) : null);
  return q.data ?? NONE;
}
const NONE: FeatureChildren = { ids: [], truncated: false };

/** The one model catalog hook every picker uses (GET /v1/models); undefined until read. With `wolf`, rows carry `reachable` for that wolf's machine. */
export function useModelCatalog(wolf?: string): QueryShape<ModelRow[]> {
  const api = useRuntime().client.api;
  return useServiceQuery(wolf ? queries.wolfModels(api, wolf) : queries.models(api));
}

export interface ThreadLookup {
  thread: AnyThreadSummary | undefined;
  gone: boolean;
  pending: boolean;
}
export function useThreadLookup(threadId: string | null): ThreadLookup {
  const api = useRuntime().client.api;
  const q = useServiceQuery(threadId ? queries.loopThread(api, threadId) : null);
  return { thread: q.data ?? undefined, gone: q.data === null, pending: q.isLoading && q.isFetching };
}

export function useSaveWolfSettings() {
  return useServiceMutation(mutations.putWolfSettings(useRuntime().client.api));
}

export function useRefreshOnWolfSettings(wolf: string | undefined, refresh: () => unknown): void {
  const client = useQueryClient();
  const subscribe = useCallback((changed: () => void) => client.getQueryCache().subscribe(changed), [client]);
  const etag = useSyncExternalStore(subscribe, () => client.getQueryData<{ etag: string }>(keys.wolfSettings(wolf ?? ""))?.etag);
  const seen = useRef<{ wolf: string | undefined; etag: string } | null>(null);
  useEffect(() => {
    if (etag === undefined) return;
    if (seen.current && seen.current.wolf === wolf && seen.current.etag !== etag) void refresh();
    seen.current = { wolf, etag };
  }, [wolf, etag, refresh]);
}

/** One wolf's host settings view (GET /v1/wolves/:name/settings); an error while the wolf is out of reach. */
export function useWolfSettingsView(wolf: string) {
  return useServiceQuery(queries.wolfSettings(useRuntime().client.api, wolf));
}

"use client";
// Activity's hooks: the only thing Activity's views call for data. The history page and the Memory tab read on demand and hold their own cursor and
// once-per-wolf bookkeeping, so these hooks give them loaders (a function that reads through the query cache, fresh each time) instead of a value.
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useRuntime } from "../../shared/app/app";
import type { Decision } from "../../shared/query/kb-decisions";
import { queries, type CurationPlan, type HistoryLoad, type MemoryStatus, type PresenceSnapshot } from "./service";

export type { CurationPlan, HistoryLoad, MemoryStatus, PresenceSnapshot };

/** Reads one page of the activity history. Each call asks the hub again (a Retry or a filter change must not show an old answer). */
export function useHistoryLoader(): (query: Record<string, string>) => Promise<HistoryLoad> {
  const api = useRuntime().client.api;
  const qc = useQueryClient();
  return useCallback((query) => qc.fetchQuery({ ...queries.history(api, query), staleTime: 0 }), [api, qc]);
}

/** Reads the presence snapshot that seeds the live feed. */
export function usePresenceLoader(): () => Promise<PresenceSnapshot> {
  const api = useRuntime().client.api;
  const qc = useQueryClient();
  return useCallback(() => qc.fetchQuery({ ...queries.presence(api), staleTime: 0 }), [api, qc]);
}

export interface MemoryLoaders {
  curationPlan: () => Promise<CurationPlan>;
  memoryStatus: (wolf: string) => Promise<MemoryStatus>;
}

/** The two reads of the Memory tab. */
export function useMemoryLoaders(): MemoryLoaders {
  const api = useRuntime().client.api;
  const qc = useQueryClient();
  return useMemo(
    () => ({
      curationPlan: () => qc.fetchQuery({ ...queries.curationPlan(api), staleTime: 0 }),
      memoryStatus: (wolf) => qc.fetchQuery({ ...queries.memoryStatus(api, wolf), staleTime: 0 }),
    }),
    [api, qc],
  );
}

/** The curator's decisions for the given domains, one cached read per domain (shared with the graph). */
export function useKbDecisions(domains: readonly string[]): Decision[] {
  const api = useRuntime().client.api;
  return useQueries({ queries: domains.map((d) => queries.kbActivity(api, d)) }).flatMap((q) => q.data?.decisions.items ?? []);
}

/** Looks up an entry's title by id (a function, so a row asks only when it renders). */
export function useEntryTitle(): (id: string) => Promise<string> {
  const api = useRuntime().client.api;
  return useCallback(async (id) => (await api.kb.getEntry({ path: { id } })).title, [api]);
}

/** True on a pack started by `wolfpack up`: there is no hub, so /v1/activity/* has nothing to answer. */
export function useLocalPack(): boolean {
  const { auth } = useRuntime();
  return useSyncExternalStore(auth.subscribe, auth.get, auth.get).local === true;
}

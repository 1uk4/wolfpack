"use client";
// Activity's hooks: the only thing Activity's views call for data. The history page and the Memory tab read on demand and hold their own cursor and
// once-per-wolf bookkeeping, so these hooks give them loaders (a function that reads through the query cache, fresh each time) instead of a value.
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { useRuntime } from "../../shared/app/app";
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
	return useMemo(() => ({
		curationPlan: () => qc.fetchQuery({ ...queries.curationPlan(api), staleTime: 0 }),
		memoryStatus: (wolf) => qc.fetchQuery({ ...queries.memoryStatus(api, wolf), staleTime: 0 }),
	}), [api, qc]);
}

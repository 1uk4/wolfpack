"use client";
// The one model catalog hook every picker uses (GET /v1/models), shared by thread, pack and settings.
import type { ModelRow } from "@wolfpack/protocol";
import { useRuntime } from "../app/app";
import { useServiceQuery, type QueryDef, type QueryShape } from "../query/hooks";
import type { Api } from "../sdk";

const catalogQuery = (api: Api): QueryDef<ModelRow[]> => ({
	queryKey: ["thread", "models"],
	staleTime: 300_000,
	queryFn: async ({ signal }) => (await api.models.list(undefined, { signal })).models,
});

const wolfCatalogQuery = (api: Api, wolf: string): QueryDef<ModelRow[]> => ({
	queryKey: ["thread", "models", wolf],
	staleTime: 60_000,
	queryFn: async ({ signal }) => (await api.models.list({ query: { wolf } }, { signal })).models,
});

/** Undefined until read. With `wolf`, rows carry `reachable` for that wolf's machine. */
export function useModelCatalog(wolf?: string): QueryShape<ModelRow[]> {
	const api = useRuntime().client.api;
	return useServiceQuery(wolf ? wolfCatalogQuery(api, wolf) : catalogQuery(api));
}

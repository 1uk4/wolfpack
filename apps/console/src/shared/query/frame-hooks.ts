"use client";
// Frame hooks any system may use. Parameters only: nothing here reads the route.
import type { AnyThreadSummary, ModelRow } from "@wolfpack/protocol";
import { useRuntime } from "../app/app";
import { mutations, queries, type FeatureChildren } from "./frame-service";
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

export function useSaveWolfSettings() {
  return useServiceMutation(mutations.putWolfSettings(useRuntime().client.api));
}

/** One wolf's host settings view (GET /v1/wolves/:name/settings); an error while the wolf is out of reach. */
export function useWolfSettingsView(wolf: string) {
  return useServiceQuery(queries.wolfSettings(useRuntime().client.api, wolf));
}

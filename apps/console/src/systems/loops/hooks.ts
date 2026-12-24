"use client";
import { useQueryClient } from "@tanstack/react-query";
import { useRuntime } from "../../shared/app/app";
import { useServiceMutation, useServiceQuery, type MutationShape, type QueryShape } from "../../shared/query/hooks";
import type { Run } from "./model";
import { isLoopsNotServed, mutations, queries, type LoopWrite, type LoopsData, type CreateResult, type NewLoop, type SaveLoopInput } from "./service";

export { isLoopsNotServed };
export { previewDraftLoop, wizardOptions, type LoopDraft } from "./api";
export type { CreateResult, LoopWrite, LoopsData, NewLoop, SaveLoopInput };

export function useLoops(): QueryShape<LoopsData> {
  return useServiceQuery(queries.list(useRuntime().client.api));
}
/** The owner's time zone once the list has loaded; `error` when it failed, `notServed` when the hub has no loops route. */
export function useLoopsTimezone(): { timezone?: string; error: QueryShape<LoopsData>["error"]; notServed: boolean } {
  const { data, error } = useLoops();
  return { ...(data ? { timezone: data.timezone } : {}), error, notServed: isLoopsNotServed(error) };
}
/** Recent runs of one loop. */
export function useLoopRuns(id: string): QueryShape<Run[]> {
  return useServiceQuery(queries.runs(useRuntime().client.api, id));
}
/** Recent runs of the given loops, by loop id. Idle while there are none. */
export function useTodayRuns(ids: readonly string[]): QueryShape<Record<string, Run[]>> {
  const api = useRuntime().client.api;
  return useServiceQuery(ids.length ? queries.today(api, ids) : null);
}
export function useSaveLoop(): MutationShape<SaveLoopInput, void> {
  return useServiceMutation(mutations.save(useRuntime().client.api));
}
export function useSetEnabled(): MutationShape<{ id: string; enabled: boolean }, void> {
  return useServiceMutation(mutations.setEnabled(useRuntime().client.api));
}
export function useCreateLoop(): MutationShape<NewLoop, CreateResult> {
  const api = useRuntime().client.api;
  return useServiceMutation(mutations.create(api, useQueryClient()));
}

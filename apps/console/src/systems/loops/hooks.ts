"use client";
import { useRuntime } from "../../shared/app/app";
import { useServiceMutation, useServiceQuery, type MutationShape, type QueryShape } from "../../shared/query/hooks";
import type { LoopItem, Run } from "./model";
import type { LoopItemMeta, LoopWrite, NewLoop } from "./api";
import { mutations, queries } from "./service";

export function useLoops(): QueryShape<LoopItem[]> {
  return useServiceQuery(queries.list());
}
/** Recent runs of one loop. */
export function useLoopRuns(id: string): QueryShape<Run[]> {
  return useServiceQuery(queries.runs(id));
}
/** Recent runs of the given loops, by loop id. Idle while there are none. */
export function useTodayRuns(ids: readonly string[]): QueryShape<Record<string, Run[]>> {
  return useServiceQuery(ids.length ? queries.today(ids) : null);
}
/** The loop's prompt (the work item's text). */
export function useLoopDetail(id: string): QueryShape<{ prompt: string }> {
  return useServiceQuery(queries.detail(id));
}
export function useSaveLoop(): MutationShape<{ id: string; write: LoopWrite; meta?: LoopItemMeta }, void> {
  return useServiceMutation(mutations.save(useRuntime().client.api));
}
export function useSetEnabled(): MutationShape<{ id: string; enabled: boolean }, void> {
  return useServiceMutation(mutations.setEnabled(useRuntime().client.api));
}
export function useRunNow(): MutationShape<{ id: string; wolf: string }, void> {
  return useServiceMutation(mutations.runNow());
}
export function useCreateLoop(): MutationShape<NewLoop, string> {
  return useServiceMutation(mutations.create());
}

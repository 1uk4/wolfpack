"use client";
import { useRuntime } from "../../shared/app/app";
import { useServiceQuery, type QueryShape } from "../../shared/query/hooks";
import type { LoopItem, Run } from "./model";
import { queries } from "./service";

export function useLoops(): QueryShape<LoopItem[]> {
  return useServiceQuery(queries.list());
}
/** Recent runs of one loop. */
export function useLoopRuns(id: string): QueryShape<Run[]> {
  return useServiceQuery(queries.runs(id));
}
export function useLoopDomains(): QueryShape<string[]> {
  return useServiceQuery(queries.domains(useRuntime().client.api));
}
/** Recent runs of the given loops, by loop id. Idle while there are none. */
export function useTodayRuns(ids: readonly string[]): QueryShape<Record<string, Run[]>> {
  return useServiceQuery(ids.length ? queries.today(ids) : null);
}

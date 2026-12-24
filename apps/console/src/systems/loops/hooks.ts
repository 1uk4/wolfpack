"use client";
import { useRuntime } from "../../shared/app/app";
import { useServiceQuery, type QueryShape } from "../../shared/query/hooks";
import type { LoopItem, Run } from "./model";
import { queries } from "./service";

export function useLoops(): QueryShape<LoopItem[]> {
  return useServiceQuery(queries.list());
}
/** Recent runs of one loop; `null` loads nothing (row closed). */
export function useLoopRuns(id: string | null): QueryShape<Run[]> {
  return useServiceQuery(id === null ? null : queries.runs(id));
}
export function useLoopDomains(): QueryShape<string[]> {
  return useServiceQuery(queries.domains(useRuntime().client.api));
}

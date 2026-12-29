"use client";
import type { AnyThreadSummary, LoopsResponse } from "@wolfpack/protocol";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { queries as frameQueries } from "../../shared/query/frame-service";
import { isLoopRunId } from "../../shared/thread/loop-run";
import { loopList } from "../../shared/query/loops-service";
import { useRuntime } from "../../shared/app/app";
import { useServiceMutation, useServiceQuery, type MutationShape, type QueryShape } from "../../shared/query/hooks";
import { mapLoop, type Run } from "./model";
import {
  draftLoop,
  isLoopsNotServed,
  isThreadRemoved,
  mutations,
  queries,
  type DraftRequest,
  type LoopDraft,
  type LoopWrite,
  type LoopsData,
  type CreateResult,
  type NewLoop,
  type SaveLoopInput,
} from "./service";

export { isLoopsNotServed };
export type { DraftRequest, LoopDraft, CreateResult, LoopWrite, LoopsData, NewLoop, SaveLoopInput };

export function useLoops(): QueryShape<LoopsData> {
  const q = useServiceQuery(loopList(useRuntime().client.api));
  const data = useMemo(() => q.data && { timezone: q.data.timezone, items: q.data.items.map(mapLoop) }, [q.data]);
  return { ...q, data };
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
export function useRunNow(): MutationShape<string, { alreadyRunning: boolean }> {
  return useServiceMutation(mutations.runNow(useRuntime().client.api));
}
/** The wolf's draft for a new loop (POST /v1/loops/draft); rejects with the hub's error. */
export function useDraftLoop(): (req: DraftRequest) => Promise<LoopDraft> {
  const api = useRuntime().client.api;
  return (req) => draftLoop(api, req);
}
/** Asks whether a run's thread is gone (404). */
export function useThreadRemoved(): (threadId: string) => Promise<boolean> {
  const api = useRuntime().client.api;
  return (id) => isThreadRemoved(api, id);
}

export interface LoopRunLookup {
  thread: AnyThreadSummary | undefined;
  gone: boolean;
}
export function useLoopRun(threadId: string | null | undefined): LoopRunLookup {
  const api = useRuntime().client.api;
  const q = useServiceQuery(threadId && isLoopRunId(threadId) ? frameQueries.loopThread(api, threadId) : null);
  return { thread: q.data ?? undefined, gone: q.data === null };
}
export function useLoopRunStart(workId: string | undefined, threadId: string): string | undefined {
  const api = useRuntime().client.api;
  const q = useServiceQuery(workId ? frameQueries.loopRunStart(api, workId, threadId) : null);
  return q.data ?? undefined;
}
export function useLoopListResponse(): QueryShape<LoopsResponse> {
  return useServiceQuery(loopList(useRuntime().client.api));
}
export function useLatestRunThread(): (loopId: string) => Promise<string | undefined> {
  const api = useRuntime().client.api;
  return useCallback(async (id) => (await api.work.listLoopRuns({ path: { id }, query: { limit: 5 } })).items.find((r) => r.threadId)?.threadId, [api]);
}

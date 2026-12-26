"use client";
// Work's hooks: the only thing Work's views call for data. Each one takes its ids as arguments (never the route), so the same hook can run twice
// at once with different ids. Query hooks return { data, error, isLoading, isFetching, refresh }; mutation hooks { run, busy, error }.
import type { V1ClientError } from "@wolfpack/client";
import { useRuntime } from "../../shared/app/app";
import { refusalText } from "../../shared/app/refusal";
import { useSlotViews } from "../../shared/slots";
import { useServiceMutation, useServiceQuery, type MutationShape, type QueryShape } from "../../shared/query/hooks";
import type { ApprovalRow, DirectGraduateBody, DirectGraduateView, GraduationView } from "../../shared/sdk";
import { useWolfThreads } from "../../shared/query/frame-hooks";
import type { ThreadFact } from "./model/threads";
import { useMemo } from "react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { domainOfWorkId, tasksByParent, type Tally } from "./model/thread-progress";
import {
  keys,
  mutations,
  queries,
  type DecideManyResult,
  type WriteResult,
  type UpdateVars,
  type WorkDetail,
  type WorkList,
  type WorkspaceOption,
} from "./service";

export type { DecideManyResult, WorkDetail, WorkList, WorkspaceOption, UpdateVars, WriteResult };

function useApi() {
  return useRuntime().client.api;
}

/** The views plugged into Work's actions row (`work.actions` slot). */
export function useWorkActionSlots() {
  return useSlotViews(useRuntime().client.prefs, "work.actions");
}

export function useWorkspaces(): QueryShape<WorkspaceOption[]> {
  return useServiceQuery(queries.workspaces(useApi()));
}

/** Every item of a workspace; `retired` also loads graduated and archived ones. `null`: nothing to load yet. */
export function useWorkList(workspace: string | null, retired: boolean): QueryShape<WorkList> {
  const api = useApi();
  return useServiceQuery(workspace === null ? null : queries.list(api, workspace, { retired }));
}

/** One item with its document, Record, children and dependencies. */
export function useWorkItem(id: string | null): QueryShape<WorkDetail> {
  const api = useApi();
  return useServiceQuery(id === null ? null : queries.item(api, id));
}

export function useMoveTargets(workspace: string, enabled: boolean): QueryShape<WorkList> {
  const api = useApi();
  return useServiceQuery(enabled ? queries.moves(api, workspace) : null);
}

export function useApprovals(): QueryShape<ApprovalRow[]> {
  return useServiceQuery(queries.requests(useApi()));
}

export function useGraduation(id: string | null): QueryShape<GraduationView> {
  const api = useApi();
  return useServiceQuery(id === null ? null : queries.graduation(api, id));
}

export function useWorkWolves(): QueryShape<string[]> {
  return useServiceQuery(queries.wolves(useApi()));
}

export function useUpdateWork(): MutationShape<UpdateVars, unknown> {
  return useServiceMutation(mutations.update(useApi()));
}
/** The etag of an item already loaded by `useWorkItem`, read from the query cache at call time. */
function useCachedEtag(): (id: string) => string | null | undefined {
  const client = useQueryClient();
  return (id) => client.getQueryData<WorkDetail>(keys.item(id))?.etag;
}

/** Give an item to a wolf from anywhere (a list row needs no etag of its own). */
export function useAssignWork(): MutationShape<{ id: string; wolf: string }, WriteResult> {
  return useServiceMutation(mutations.assign(useApi(), useCachedEtag()));
}
/** Move an item under `to`, or to the top level with `null`. */
export function useMoveWork(): MutationShape<{ id: string; to: string | null }, WriteResult> {
  return useServiceMutation(mutations.move(useApi(), useCachedEtag()));
}
/** Every wolf's threads (the shared, paged thread list), as the rows Work reads. */
export function useFeatureThreads(): QueryShape<ThreadFact[]> {
  const q = useWolfThreads();
  return q as unknown as QueryShape<ThreadFact[]>;
}
/** Create (or reopen) a feature's thread; `run` resolves with the thread id. */
export function useOpenFeatureThread(): MutationShape<{ wolf: string; workItemId: string; reopen?: string }, string> {
  return useServiceMutation(mutations.openThread(useApi()));
}
export function useHoldWork(): MutationShape<{ id: string; etag: string }, unknown> {
  return useServiceMutation(mutations.hold(useApi()));
}
export function useUnholdWork(): MutationShape<{ id: string; etag: string }, unknown> {
  return useServiceMutation(mutations.unhold(useApi()));
}
export function useDecideRequests(): MutationShape<{ decisions: { id: string; action: "approve" | "reject" }[] }, DecideManyResult> {
  return useServiceMutation(mutations.decideMany(useApi()));
}

export function useDecideRequest(): MutationShape<{ rid: string; decision: "approve" | "reject" }, unknown> {
  return useServiceMutation(mutations.decide(useApi()));
}
export function usePreviewGraduation(): MutationShape<{ id: string }, unknown> {
  return useServiceMutation(mutations.previewGraduation(useApi()));
}
/** Confirms the stored preview. The answer's `graduated` state carries the filed request (`filedRequest`) when the caller was not the owner. */
export function useConfirmGraduation(): MutationShape<{ id: string; token: string }, GraduationView> {
  return useServiceMutation(mutations.confirmGraduation(useApi()));
}
/** Owner only: graduate now, sending `contributions` with `via` from the caller. Refreshes the item, the lists and the graduation status. */
export function useGraduateDirect(): MutationShape<{ id: string } & DirectGraduateBody, DirectGraduateView> {
  return useServiceMutation(mutations.graduateDirect(useApi()));
}

/** A failed write in the owner's words: a stale etag is "Changed elsewhere", and a conflict shows the hub's own text. */
export function explainWorkError(e: V1ClientError): string {
  if (e.code === "precondition_failed") return "Changed elsewhere; reloaded.";
  if (e.code === "conflict") return e.message;
  if (e.code === "preview_stale") return "The preview changed, review it again.";
  return refusalText(e);
}

/** Every row of the loaded lists. As the `combine` of useQueries its result keeps its identity while the data is unchanged. */
const allItems = (results: readonly { data?: unknown }[]) => results.flatMap((l) => (l.data as WorkList | undefined)?.items ?? []);

/**
 * Task progress for threads bound to a work item, by bound id: the item's own tasks, or its parent feature's when it is a task.
 * One cached live-list query per workspace (shared with the Work page), not one per thread.
 */
export function useBoundProgress(boundIds: readonly string[]): Map<string, Tally> {
  const api = useApi();
  const domains = [...new Set(boundIds.flatMap((id) => domainOfWorkId(id) ?? []))].sort();
  const items = useQueries({
    combine: allItems,
    queries: domains.map((d) => {
      const q = queries.list(api, d, { retired: true });
      return { queryKey: q.queryKey, queryFn: q.queryFn, ...(q.meta ? { meta: q.meta } : {}) };
    }),
  });
  const idsKey = boundIds.join(",");
  return useMemo(() => {
    const out = new Map<string, Tally>();
    if (items.length === 0) return out;
    const tallies = tasksByParent(items);
    const parentOf = new Map(items.map((i) => [i.id, i.partOf] as const));
    for (const id of idsKey === "" ? [] : idsKey.split(",")) {
      const t = tallies.get(id) ?? (parentOf.get(id) ? tallies.get(parentOf.get(id)!) : undefined);
      if (t) out.set(id, t);
    }
    return out;
  }, [items, idsKey]);
}

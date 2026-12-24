"use client";
// "The owner's workspace ids" for the Loops domain tabs and the New loop wizard's Domain select. It reads the one workspaces cache
// (the Pack page's), so a workspace added or removed there shows up here without a reload.
import { useMemo } from "react";
import { useRuntime } from "./app/app";
import { queries } from "./query/frame-service";
import { useServiceQuery, type QueryShape } from "./query/hooks";

export function useWorkspaceIds(): QueryShape<string[]> {
  const q = useServiceQuery(queries.workspaces(useRuntime().client.api));
  const data = useMemo(() => q.data?.map((w) => w.id), [q.data]);
  return {
    data,
    error: q.error,
    isLoading: q.isLoading,
    isFetching: q.isFetching,
    stale: q.stale,
    updatedAt: q.updatedAt,
    refresh: q.refresh,
  };
}

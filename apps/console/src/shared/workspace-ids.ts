"use client";
// The one source for "the owner's workspace ids": the Loops domain tabs and the New loop wizard's Domain select read it.
import { useRuntime } from "./app/app";
import { queries } from "./query/frame-service";
import { useServiceQuery, type QueryShape } from "./query/hooks";

export function useWorkspaceIds(): QueryShape<string[]> {
  return useServiceQuery(queries.workspaceIds(useRuntime().client.api));
}

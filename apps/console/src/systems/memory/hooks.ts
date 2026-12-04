"use client";
// Memory's hooks. Parameters only: the wolf and the node come from the caller (two panes can show two wolves), nothing reads the route.
import { useRuntime } from "../../shared/app/app";
import { useServiceQuery, type QueryShape } from "../../shared/query/hooks";
import { queries, type MemoryTreeView } from "./service";

/** The memory tree of `wolf`, or the observations behind node `workId` when given. */
export function useMemoryTree(wolf: string, workId?: string): QueryShape<MemoryTreeView> {
	const rt = useRuntime();
	return useServiceQuery(queries.tree(rt.client.api, wolf, workId));
}

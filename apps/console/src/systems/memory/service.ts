// Memory's service (decision 0105): the memory tree of one wolf (observation counts per feature and task), and the observations behind one node.
// Refresh: the protocol has no v1 memory event yet (`memory.observations` is in NOT_YET_EMITTED, shared/events/hub.ts), so there is no events table
// and nothing is registered in shared/query/services.ts. The tree is read with the query client's default staleTime and refetched on focus or by `refresh`.
// When a v1 memory event lands, add an `events` table here that invalidates `keys.all` and register it.
import type { QueryKey } from "@tanstack/react-query";
import type { QueryDef } from "../../shared/query/hooks";
import type { Answer, Api } from "../../shared/sdk";

export type MemoryTree = Answer<Api["memory"]["tree"]>;
export type MemoryNodeObservations = Answer<Api["memory"]["nodeObservations"]>;
/** The tree answer when no node is chosen, the node's observations when one is. */
export type MemoryTreeView = MemoryTree | MemoryNodeObservations;

/** The archived-list cap asked for a node (the hub's own default is 100). */
export const NODE_LIMIT = 100;

export const keys = {
	all: ["memory"] as const,
	tree: (wolf: string): QueryKey => ["memory", "tree", wolf],
	node: (wolf: string, workId: string): QueryKey => ["memory", "tree", wolf, workId],
};

export const queries = {
	/** The whole tree of `wolf`; with `workId` (a feature id, a task id or `den`), the observations behind that node. */
	tree: (api: Api, wolf: string, workId?: string): QueryDef<MemoryTreeView> => ({
		queryKey: workId === undefined ? keys.tree(wolf) : keys.node(wolf, workId),
		queryFn: () => workId === undefined
			? api.memory.tree({ path: { name: wolf } })
			: api.memory.nodeObservations({ path: { name: wolf, workId }, query: { limit: NODE_LIMIT } }),
	}),
};

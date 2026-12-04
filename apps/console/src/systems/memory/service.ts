// Memory's service: one wolf's memory status, pool tree, topics and the three writes (Consolidate, Promote, Keep local), over the SDK's `/v1` client.
// No v1 memory event exists yet (topic `memory.observations` is not emitted), so nothing here is event-driven: the hooks poll while a job runs.
import type { QueryKey } from "@tanstack/react-query";
import type { MutationDef, QueryDef } from "../../shared/query/hooks";
import type { Api } from "../../shared/sdk";

type Of<K extends keyof Api["memory"]> = Api["memory"][K] extends (...a: never[]) => Promise<infer R> ? R : never;
export type Status = Of<"status">;
export type Tree = Of<"tree">;
export type Topics = Of<"topics">;
export type Topic = Of<"getTopic">;
export type NodeObservations = Of<"nodeObservations">;
export type ConsolidateResult = Of<"consolidate">;
export type PromoteResult = Of<"promote">;

export const keys = {
	all: ["memory"] as const,
	status: (wolf: string): QueryKey => ["memory", wolf, "status"],
	tree: (wolf: string): QueryKey => ["memory", wolf, "tree"],
	topics: (wolf: string): QueryKey => ["memory", wolf, "topics"],
	topic: (wolf: string, id: string): QueryKey => ["memory", wolf, "topic", id],
	node: (wolf: string, id: string): QueryKey => ["memory", wolf, "node", id],
	wolves: (): QueryKey => ["memory", "wolves"],
};

export const queries = {
	wolves: (api: Api): QueryDef<string[]> => ({
		queryKey: keys.wolves(),
		queryFn: async ({ signal }) => (await api.wolves.list(undefined, { signal })).items.filter((w) => w.status !== "retired").map((w) => w.name),
	}),
	status: (api: Api, wolf: string): QueryDef<Status> => ({ queryKey: keys.status(wolf), queryFn: ({ signal }) => api.memory.status({ path: { name: wolf } }, { signal }) }),
	tree: (api: Api, wolf: string): QueryDef<Tree> => ({ queryKey: keys.tree(wolf), queryFn: ({ signal }) => api.memory.tree({ path: { name: wolf } }, { signal }) }),
	topics: (api: Api, wolf: string): QueryDef<Topics> => ({ queryKey: keys.topics(wolf), queryFn: ({ signal }) => api.memory.topics({ path: { name: wolf } }, { signal }) }),
	topic: (api: Api, wolf: string, id: string): QueryDef<Topic> => ({ queryKey: keys.topic(wolf, id), queryFn: ({ signal }) => api.memory.getTopic({ path: { name: wolf, id }, query: { scope: "session" } }, { signal }) }),
	node: (api: Api, wolf: string, id: string): QueryDef<NodeObservations> => ({ queryKey: keys.node(wolf, id), queryFn: ({ signal }) => api.memory.nodeObservations({ path: { name: wolf, workId: id } }, { signal }) }),
};

export const mutations = {
	consolidate: (api: Api): MutationDef<{ wolf: string }, ConsolidateResult> => ({
		mutationFn: (v) => api.memory.consolidate({ path: { name: v.wolf } }),
		invalidate: (v) => [keys.status(v.wolf), keys.tree(v.wolf), keys.topics(v.wolf)],
	}),
	promote: (api: Api): MutationDef<{ wolf: string; ids?: string[] }, PromoteResult> => ({
		mutationFn: (v) => api.memory.promote({ path: { name: v.wolf }, body: v.ids?.length ? { ids: v.ids } : {} }),
		invalidate: (v) => [keys.status(v.wolf), keys.topics(v.wolf)],
	}),
	keepLocal: (api: Api): MutationDef<{ wolf: string; id: string; keepLocal: boolean }, unknown> => ({
		mutationFn: (v) => api.memory.keepLocal({ path: { name: v.wolf, id: v.id }, body: { keepLocal: v.keepLocal } }),
		invalidate: (v) => [keys.topics(v.wolf), keys.topic(v.wolf, v.id)],
	}),
};

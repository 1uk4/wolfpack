"use client";
// Memory's hooks: the only thing the Memory views call for data.
import { useRuntime } from "../../shared/app/app";
import { useServiceMutation, useServiceQuery, type QueryShape } from "../../shared/query/hooks";
import { mutations, queries, type NodeObservations, type Status, type Topic, type Topics, type Tree } from "./service";

export type { NodeObservations, Status, Topic, Topics, Tree };

function useApi() {
	return useRuntime().client.api;
}

export function useMemoryWolves(): QueryShape<string[]> {
	return useServiceQuery(queries.wolves(useApi()));
}
export function useMemoryStatus(wolf: string | null): QueryShape<Status> {
	const api = useApi();
	return useServiceQuery(wolf ? queries.status(api, wolf) : null);
}
export function useMemoryTree(wolf: string | null): QueryShape<Tree> {
	const api = useApi();
	return useServiceQuery(wolf ? queries.tree(api, wolf) : null);
}
export function useMemoryTopics(wolf: string | null): QueryShape<Topics> {
	const api = useApi();
	return useServiceQuery(wolf ? queries.topics(api, wolf) : null);
}
export function useMemoryTopic(wolf: string | null, id: string | null): QueryShape<Topic> {
	const api = useApi();
	return useServiceQuery(wolf && id ? queries.topic(api, wolf, id) : null);
}
export function useMemoryNode(wolf: string | null, id: string | null): QueryShape<NodeObservations> {
	const api = useApi();
	return useServiceQuery(wolf && id ? queries.node(api, wolf, id) : null);
}
export function useConsolidate() {
	return useServiceMutation(mutations.consolidate(useApi()));
}
export function usePromote() {
	return useServiceMutation(mutations.promote(useApi()));
}
export function useKeepLocal() {
	return useServiceMutation(mutations.keepLocal(useApi()));
}

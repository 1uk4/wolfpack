"use client";
// Memory's hooks: the only thing the Memory views call for data.
import { useWolfNames } from "../../shared/wolf-names";
import { useRuntime } from "../../shared/app/app";
import { useServiceMutation, useServiceQuery, type QueryShape } from "../../shared/query/hooks";
import { mutations, queries, type MachineKeyState, type NodeObservations, type MemoryTree, type Observations, type Status, type ThreadContext, type Topic, type Topics, type WorkRecord } from "./service";

export type { MachineKeyState, NodeObservations, Observations, Status, ThreadContext, Topic, Topics, MemoryTree, WorkRecord };

function useApi() {
	return useRuntime().client.api;
}

export function useMemoryWolves(): QueryShape<string[]> {
	return useWolfNames();
}
export function useMemoryStatus(wolf: string | null): QueryShape<Status> {
	const api = useApi();
	return useServiceQuery(wolf ? queries.status(api, wolf) : null);
}
export function useMemoryTree(wolf: string | null): QueryShape<MemoryTree> {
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
export function useMemoryObservations(wolf: string | null): QueryShape<Observations> {
	const api = useApi();
	return useServiceQuery(wolf ? queries.observations(api, wolf) : null);
}
/** A work item's Record: a thin read over the v1 work op (Memory never imports the work system). */
export function useWorkRecord(id: string | null): QueryShape<WorkRecord> {
	const api = useApi();
	return useServiceQuery(id ? queries.record(api, id) : null);
}
export function useBoundItem(threadId: string | null): QueryShape<string | null> {
	const api = useApi();
	return useServiceQuery(threadId ? queries.bound(api, threadId) : null);
}
export function useThreadContext(threadId: string | null): QueryShape<ThreadContext> {
	const api = useApi();
	return useServiceQuery(threadId ? queries.context(api, threadId) : null);
}
export function useMachineKeys(): QueryShape<MachineKeyState[]> {
	return useServiceQuery(queries.machineKeys(useApi()));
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
export function useCompact() {
	return useServiceMutation(mutations.compact(useApi()));
}

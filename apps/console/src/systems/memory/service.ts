// Memory's service: one wolf's memory status, pool tree, topics and the three writes (Consolidate, Promote, Keep local), over the SDK's `/v1` client.
// No v1 memory event exists yet (topic `memory.observations` is not emitted), so nothing here is event-driven: the hooks poll while a job runs.
import type { QueryKey } from "@tanstack/react-query";
import type { MutationDef, QueryDef } from "../../shared/query/hooks";
import type { Api } from "../../shared/sdk";
import { transportsOf } from "../../shared/pack/wolf-transports";

type Of<K extends keyof Api["memory"]> = Api["memory"][K] extends (...a: never[]) => Promise<infer R> ? R : never;
export type Status = Of<"status">;
export type MemoryTree = Of<"tree">;
export type MemoryNodeObservations = Of<"nodeObservations">;
/** The tree answer when no node is chosen, the node's observations when one is. */
export type MemoryTreeView = MemoryTree | MemoryNodeObservations;
/** The archived-list cap asked for a node (the hub's own default is 100). */
export const NODE_LIMIT = 100;
export type Topics = Of<"topics">;
export type Topic = Of<"getTopic">;
export type NodeObservations = Of<"nodeObservations">;
export type ConsolidateResult = Of<"consolidate">;
export type PromoteResult = Of<"promote">;
export type Observations = Of<"observations">;
export type WorkRecord = Awaited<ReturnType<Api["work"]["getRecord"]>>;
export type ThreadContext = Awaited<ReturnType<Api["threads"]["context"]>>;
/** One machine's chat-key state, as the memory buttons read it: the key names the machine holds. */
export interface MachineKeyState {
  machine: string;
  keys: { name: string; set: boolean }[];
  /** Every wolf on the machine runs on the Claude subscription, so it needs no API key. */ subscription?: boolean;
}

export const keys = {
  all: ["memory"] as const,
  status: (wolf: string): QueryKey => ["memory", wolf, "status"],
  tree: (wolf: string): QueryKey => ["memory", "tree", wolf],
  topics: (wolf: string): QueryKey => ["memory", wolf, "topics"],
  topic: (wolf: string, id: string): QueryKey => ["memory", wolf, "topic", id],
  node: (wolf: string, id: string): QueryKey => ["memory", "tree", wolf, id],
  observations: (wolf: string): QueryKey => ["memory", wolf, "observations"],
  record: (id: string): QueryKey => ["memory", "record", id],
  bound: (threadId: string): QueryKey => ["memory", "bound", threadId],
  context: (threadId: string): QueryKey => ["memory", "context", threadId],
  machineKeys: (): QueryKey => ["memory", "machine-keys"],
};

/** The whole tree of `wolf`; with `workId` (a feature id, a task id or `den`), the observations behind that node. */
function treeQuery(api: Api, wolf: string): QueryDef<MemoryTree>;
function treeQuery(api: Api, wolf: string, workId: string): QueryDef<MemoryNodeObservations>;
function treeQuery(api: Api, wolf: string, workId?: string): QueryDef<MemoryTreeView> {
  return {
    queryKey: workId === undefined ? keys.tree(wolf) : keys.node(wolf, workId),
    queryFn: ({ signal }) =>
      workId === undefined
        ? api.memory.tree({ path: { name: wolf } }, { signal })
        : api.memory.nodeObservations({ path: { name: wolf, workId }, query: { limit: NODE_LIMIT } }, { signal }),
  };
}

export const queries = {
  status: (api: Api, wolf: string): QueryDef<Status> => ({
    queryKey: keys.status(wolf),
    queryFn: ({ signal }) => api.memory.status({ path: { name: wolf } }, { signal }),
  }),
  tree: treeQuery,
  topics: (api: Api, wolf: string): QueryDef<Topics> => ({
    queryKey: keys.topics(wolf),
    queryFn: ({ signal }) => api.memory.topics({ path: { name: wolf } }, { signal }),
  }),
  topic: (api: Api, wolf: string, id: string): QueryDef<Topic> => ({
    queryKey: keys.topic(wolf, id),
    queryFn: ({ signal }) => api.memory.getTopic({ path: { name: wolf, id }, query: { scope: "session" } }, { signal }),
  }),
  observations: (api: Api, wolf: string): QueryDef<Observations> => ({
    queryKey: keys.observations(wolf),
    queryFn: ({ signal }) => api.memory.observations({ path: { name: wolf }, query: { limit: 500 } }, { signal }),
  }),
  /** A work item's Record (title, stage, partOf, record text): a thin read over the v1 work op; Memory never imports the work system. */
  record: (api: Api, id: string): QueryDef<WorkRecord> => ({
    queryKey: keys.record(id),
    queryFn: ({ signal }) => api.work.getRecord({ path: { id } }, { signal }),
  }),
  /** The work item this thread is bound to (null when none): from the thread detail, one message is enough. */
  bound: (api: Api, threadId: string): QueryDef<string | null> => ({
    queryKey: keys.bound(threadId),
    queryFn: async ({ signal }) => (await api.threads.get({ path: { id: threadId }, query: { limit: 1 } }, { signal })).boundWorkItem ?? null,
  }),
  context: (api: Api, threadId: string): QueryDef<ThreadContext> => ({
    queryKey: keys.context(threadId),
    queryFn: ({ signal }) => api.threads.context({ path: { id: threadId } }, { signal }),
  }),
  /** Every machine's key names (Pack → Keys holds them). A machine whose keys cannot be read is left out, so a failed read never hides the buttons. */
  machineKeys: (api: Api): QueryDef<MachineKeyState[]> => ({
    queryKey: keys.machineKeys(),
    queryFn: async ({ signal }) => {
      const [list, presence] = await Promise.all([
        api.machines.list(undefined, { signal }),
        api.presence.get(undefined, { signal }).catch((e: unknown) => {
          if (signal.aborted) throw e;
          return null;
        }),
      ]);
      const out = await Promise.all(
        list.machines.map(async (m) => {
          try {
            const keys = (await api.machines.keys({ path: { id: m.name } }, { signal })).keys;
            const w = transportsOf(m.name, presence).wolves;
            return { machine: m.name, keys, ...(w && w.length > 0 && w.every((x) => x.transport === "subscription") ? { subscription: true } : {}) };
          } catch {
            return null;
          }
        }),
      );
      return out.filter((m): m is MachineKeyState => m !== null);
    },
  }),
  node: (api: Api, wolf: string, id: string): QueryDef<NodeObservations> => ({
    queryKey: keys.node(wolf, id),
    queryFn: ({ signal }) => api.memory.nodeObservations({ path: { name: wolf, workId: id }, query: { limit: 100 } }, { signal }),
  }),
};

export const mutations = {
  compact: (api: Api): MutationDef<{ threadId: string }, unknown> => ({
    mutationFn: (v) => api.threads.compact({ path: { id: v.threadId }, body: {} }),
    invalidate: (v) => [keys.context(v.threadId)],
  }),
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

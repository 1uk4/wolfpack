// The curator's recent decisions for one domain (GET /v1/kb/activity, decisions.items), shared by Activity (a promote row's outcome) and the Knowledge
// graph (a memory flight's final leg). One query key and one def, so both systems mounted at once make one fetch through the shared query cache.
import type { QueryKey } from "@tanstack/react-query";
import type { QueryDef } from "./hooks";
import type { Answer, Api } from "../sdk";

export type Decision = Answer<Api["kb"]["activity"]>["decisions"]["items"][number];

/** The whole answer of GET /v1/kb/activity?domain=<d>&limit=200: decisions (Activity, graph flights) and changes (the replayer) read one cached request. */
export type KbActivityAnswer = Answer<Api["kb"]["activity"]>;
export type KbChangeRow = KbActivityAnswer["changes"]["domains"][number]["items"][number];

/** The page size of the KB activity read. */
export const KB_ACTIVITY_LIMIT = 200;

export const kbActivityKey = (domain: string): QueryKey => ["activity", "kb-activity", domain];

/**
 * One domain's KB activity. The hub's read is expensive (1 CPU), so the client reads it sparingly:
 * - staleTime 60s: opening a consumer (Activity, the graph, the replayer) refetches once when the cache is older, and reuses it otherwise;
 * - no refetch on window focus, no retry (a failed or aborted read is not re-issued) and no retry of an errored query on mount;
 * - the abort signal is NOT passed to the fetch (a consumer unmounting must not cancel it; the answer lands in the cache for the next consumer);
 * - never add `since`: the hub's indexed read stalls on it, and never invalidate this key on graph.changed (that overloaded the hub).
 */
export const kbActivityQuery = (
  api: Api,
  domain: string,
): QueryDef<KbActivityAnswer> & { retry: false; refetchOnMount: true; refetchOnWindowFocus: false; retryOnMount: false; gcTime: number } => ({
  queryKey: kbActivityKey(domain),
  queryFn: () => api.kb.activity({ query: { domain, limit: KB_ACTIVITY_LIMIT } }),
  staleTime: 60_000,
  gcTime: 10 * 60_000,
  retry: false,
  refetchOnMount: true,
  refetchOnWindowFocus: false,
  retryOnMount: false,
});

/** A decision answers a promote of topic `t` when it is for `t` or one of its split parts (`t~suffix`). */
export const decisionMatchesTopic = (denTopicId: string, topic: string): boolean => denTopicId === topic || denTopicId.startsWith(`${topic}~`);

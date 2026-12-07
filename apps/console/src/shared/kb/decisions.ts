// The curator's recent decisions for one domain (GET /v1/kb/activity, decisions.items), shared by Activity (a promote row's outcome) and the Knowledge
// graph (a memory flight's final leg). One query key and one def, so both systems mounted at once make one fetch through the shared query cache.
import type { QueryKey } from "@tanstack/react-query";
import type { QueryDef } from "../query/hooks";
import type { Answer, Api } from "../sdk";

export type Decision = Answer<Api["kb"]["activity"]>["decisions"]["items"][number];

export const kbDecisionsKey = (domain: string): QueryKey => ["activity", "kb-decisions", domain];

/** The curator's recent decisions for one domain; no polling (60 s fresh), callers refetch on their own trigger. */
export const kbDecisionsQuery = (api: Api, domain: string): QueryDef<Decision[]> => ({
	queryKey: kbDecisionsKey(domain),
	queryFn: async ({ signal }) => (await api.kb.activity({ query: { domain, limit: 200 } }, { signal })).decisions.items,
	staleTime: 60_000,
});

/** A decision answers a promote of topic `t` when it is for `t` or one of its split parts (`t~suffix`). */
export const decisionMatchesTopic = (denTopicId: string, topic: string): boolean => denTopicId === topic || denTopicId.startsWith(`${topic}~`);

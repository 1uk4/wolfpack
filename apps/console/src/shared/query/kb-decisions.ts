// The curator's recent decisions for one domain (GET /v1/kb/activity, decisions.items), shared by Activity (a promote row's outcome) and the Knowledge
// graph (a memory flight's final leg). One query key and one def, so both systems mounted at once make one fetch through the shared query cache.
import type { QueryKey } from "@tanstack/react-query";
import type { QueryDef } from "./hooks";
import type { Answer, Api } from "../sdk";

export type Decision = Answer<Api["kb"]["activity"]>["decisions"]["items"][number];

/** The whole answer of GET /v1/kb/activity?domain=<d>&limit=200: decisions (Activity, graph flights) and changes (the replayer) read one cached request. */
export type KbActivityAnswer = Answer<Api["kb"]["activity"]>;
export type KbChangeRow = KbActivityAnswer["changes"]["domains"][number]["items"][number];

export const kbDecisionsKey = (domain: string): QueryKey => ["activity", "kb-activity", domain];

/** One domain's KB activity; no polling (60 s fresh), callers refetch on their own trigger. Never add `since`: the hub's indexed read stalls on it. */
export const kbActivityQuery = (api: Api, domain: string): QueryDef<KbActivityAnswer> => ({
	queryKey: kbDecisionsKey(domain),
	queryFn: ({ signal }) => api.kb.activity({ query: { domain, limit: 200 } }, { signal }),
	staleTime: 60_000,
});

/** A decision answers a promote of topic `t` when it is for `t` or one of its split parts (`t~suffix`). */
export const decisionMatchesTopic = (denTopicId: string, topic: string): boolean => denTopicId === topic || denTopicId.startsWith(`${topic}~`);

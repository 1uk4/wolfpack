// Activity's service (decision 0105): the hub's activity history, the presence snapshot that seeds the live feed, and the two reads of the Memory tab.
// The live feed itself (`pack.activity` events folded by a reducer) is a stream and stays outside the cache; only its seed and the page reads come
// through here. Nothing here reads the route or the runtime. Nothing is kept on the device. Pages are read on demand (the page owns its cursor), so the
// service has no events table: a page the owner reloads is fetched fresh.
import type { QueryKey } from "@tanstack/react-query";
import type { ActivityHistoryQuery } from "@wolfpack/protocol";
import type { QueryDef } from "../../shared/query/hooks";
import type { Answer, Api } from "../../shared/sdk";
import { classifyFailure } from "../../shared/activity-feed/classify-failure";
import type { Decision } from "./model/memory-outcome";
import type { HistoryRow } from "./model/history-state";

export type HistoryLoad =
	| { kind: "page"; rows: readonly HistoryRow[]; nextCursor?: string }
	/** The hub refused (403) or does not have the route (404): nothing to show, and not an error. */
	| { kind: "empty" }
	/** A 401: the browser client already dropped the token and the shell shows the sign-in path; the page shows nothing of its own. */
	| { kind: "signed-out" };

export type PresenceSnapshot = Answer<Api["activity"]["presence"]>;
export type MemoryStatus = Answer<Api["memory"]["status"]>;
export type CurationPlan = Answer<Api["kb"]["curationPlan"]>;

export const keys = {
	all: ["activity"] as const,
	history: (query: Record<string, string>): QueryKey => ["activity", "history", query],
	kbDecisions: (domain: string): QueryKey => ["activity", "kb-decisions", domain],
	presence: (): QueryKey => ["activity", "presence"],
	memoryStatus: (wolf: string): QueryKey => ["activity", "memory-status", wolf],
	curationPlan: (): QueryKey => ["activity", "curation-plan"],
};

/** The v1 page of GET /v1/activity/history: `{ items, next }`, `next` null on the last page. */
interface HistoryPage { items: readonly HistoryRow[]; next: string | null }

export const queries = {
	/** The curator's recent decisions for one domain (GET /v1/kb/activity): where a promote row reads what became of its topic. */
	kbDecisions: (api: Api, domain: string): QueryDef<Decision[]> => ({
		queryKey: keys.kbDecisions(domain),
		queryFn: async ({ signal }) => (((await api.kb.activity({ query: { domain, limit: 200 } } as never, { signal } as never)) as unknown as { decisions?: { items?: Decision[] } }).decisions?.items ?? []),
		staleTime: 60_000,
	}),
	/** One page of GET /v1/activity/history (`query` is the hub query from historyQueryFromParams, plus `cursor` for later pages). */
	history: (api: Api, query: Record<string, string>): QueryDef<HistoryLoad> => ({
		queryKey: keys.history(query),
		queryFn: async ({ signal }): Promise<HistoryLoad> => {
			try {
				const page = (await api.activity.history({ query: query as unknown as ActivityHistoryQuery }, { signal })) as unknown as HistoryPage;
				return { kind: "page", rows: page.items, ...(page.next ? { nextCursor: page.next } : {}) };
			} catch (e) {
				const c = classifyFailure(e);
				if (c === "error") throw e;
				return { kind: c };
			}
		},
	}),
	/** Who is online and what they are doing, the seed of the live feed. */
	presence: (api: Api): QueryDef<PresenceSnapshot> => ({ queryKey: keys.presence(), queryFn: ({ signal }) => api.activity.presence(undefined, { signal }) }),
	/** One wolf's memory status (its stuck-saves summary). */
	memoryStatus: (api: Api, wolf: string): QueryDef<MemoryStatus> => ({ queryKey: keys.memoryStatus(wolf), queryFn: ({ signal }) => api.memory.status({ path: { name: wolf } }, { signal }) }),
	/** The curator queue. */
	curationPlan: (api: Api): QueryDef<CurationPlan> => ({ queryKey: keys.curationPlan(), queryFn: ({ signal }) => api.kb.curationPlan(undefined, { signal }) }),
};

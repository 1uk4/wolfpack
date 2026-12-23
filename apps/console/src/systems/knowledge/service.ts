// Knowledge's service (decision 0105): reads only, there is no write on purpose (the page is read-only in both modes). The client already points at one base
// URL (modes.ts): the hub, or in the desktop bundle workerd's `/direct/v1`, which serves the local mirror. The domain list and the recent changes keep a device
// copy for offline reading; entries and search results never do. Reads refetch on `kb.changed`.
import type { QueryKey } from "@tanstack/react-query";
import type { ServiceEvents } from "../../shared/query/event-bridge";
import type { QueryDef } from "../../shared/query/hooks";
import type { Answer, Api } from "../../shared/sdk";
import type { KbEntryDetail, KbUsage } from "./model";

export type KbHit = Answer<Api["kb"]["search"]>["hits"][number];
export type KbCommit = Answer<Api["kb"]["listCommits"]>["items"][number];
export type EntryResult = { kind: "ready"; entry: KbEntryDetail } | { kind: "not_found" } | { kind: "unavailable" };

export type UsageResult = { kind: "ready"; usage: KbUsage } | { kind: "unavailable" };

export const keys = {
  usage: (domain: string): QueryKey => ["kb", "usage", domain],
  all: ["kb"] as const,
  domains: (): QueryKey => ["kb", "domains"],
  search: (query: string, domain: string | null): QueryKey => ["kb", "search", domain ?? "*", query],
  commits: (domain: string | null): QueryKey => ["kb", "commits", domain ?? "*"],
  allCommits: (): QueryKey => ["kb", "commits"],
  entry: (id: string): QueryKey => ["kb", "entry", id],
  allEntries: (): QueryKey => ["kb", "entry"],
};

export const queries = {
  domains: (api: Api): QueryDef<{ id: string; name?: string }[]> => ({
    queryKey: keys.domains(),
    queryFn: async ({ signal }) => (await api.kb.listDomains(undefined, { signal })).items,
    meta: { persist: true },
  }),
  /** Search hits for a query (all domains the caller may read, or one). Not kept on the device. */
  search: (api: Api, query: string, domain: string | null): QueryDef<KbHit[]> => ({
    queryKey: keys.search(query, domain),
    queryFn: async ({ signal }) => (await api.kb.search({ body: { query, limit: 20, ...(domain ? { workspace: domain } : {}) } }, { signal })).hits,
  }),
  /** One domain's read counters. A hub without the route (404) or with counters off (503) is the answer "unavailable", not an error. */
  usage: (api: Api, domain: string): QueryDef<UsageResult> => ({
    queryKey: keys.usage(domain),
    queryFn: async ({ signal }): Promise<UsageResult> => {
      try {
        return { kind: "ready", usage: await api.kb.usage({ path: { domain } }, { signal }) };
      } catch (e) {
        if (signal.aborted) throw e;
        const x = e as { code?: string; status?: number } | null;
        if (x?.status === 404 || x?.status === 503 || x?.code === "kb_unavailable" || x?.code === "not_found") return { kind: "unavailable" };
        throw e;
      }
    },
  }),
  /** The newest commits of the KB (one domain or all). */
  commits: (api: Api, domain: string | null): QueryDef<KbCommit[]> => ({
    queryKey: keys.commits(domain),
    queryFn: async ({ signal }) => (await api.kb.listCommits({ query: { limit: 15, ...(domain ? { domain } : {}) } }, { signal })).items,
    meta: { persist: true },
  }),
  /**
   * One entry. "No such entry" and "no wolf can read the KB right now" are answers, not errors: they come back as data so the page can say which.
   * Anything else is an error state with Retry. Not kept on the device.
   */
  entry: (api: Api, id: string): QueryDef<EntryResult> => ({
    queryKey: keys.entry(id),
    queryFn: async ({ signal }): Promise<EntryResult> => {
      try {
        return { kind: "ready", entry: await api.kb.getEntry({ path: { id } }, { signal }) };
      } catch (e) {
        if (signal.aborted) throw e;
        const x = e as { code?: string; status?: number } | null;
        if (x?.code === "not_found" || x?.status === 404) return { kind: "not_found" };
        if (x?.code === "unavailable" || x?.code === "machine_offline" || x?.status === 503) return { kind: "unavailable" };
        throw e;
      }
    },
  }),
};

/** A `kb.changed` event reads the commits and the open entries again, not the domains or the search results (those change with other events). */
export const events: ServiceEvents = {
  debounceMs: 800,
  topics: {
    "kb.changed": { keys: () => [keys.allCommits(), keys.allEntries()] },
    // A graduation writes entries and moves the curator queue: the section lists, entries, commits and KB activity read again (all of `["kb"]`, and the activity page's KB read).
    "work.items": { keys: (ev) => (ev.type === "work.graduated" || ev.type === "request.decided" ? [keys.all, ["activity", "kb-activity"]] : []) },
  },
};
export const knowledgeEvents = events;

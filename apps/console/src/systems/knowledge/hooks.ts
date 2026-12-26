"use client";
// Knowledge's hooks: the only thing Knowledge's views call for data. Ids, domains and the search text come in as arguments.
import { useRuntime } from "../../shared/app/app";
import { useServiceQuery, type QueryShape } from "../../shared/query/hooks";
import { queries, type UsageResult, type EntryResult, type KbCommit, type KbHit } from "./service";

export type { EntryResult, KbCommit, KbHit };

function useApi() {
  return useRuntime().client.api;
}

/** True in the desktop bundle when workerd's direct path answers: reads come from the local mirror and are read-only. */
export function useReadingLocalCopy(): boolean {
  return useRuntime().mode.mode === "direct";
}

export function useKbDomains(): QueryShape<{ id: string; name?: string }[]> {
  return useServiceQuery(queries.domains(useApi()));
}

/** Search hits for a query. An empty query loads nothing. */
export function useKbSearch(query: string, domain: string | null): QueryShape<KbHit[]> {
  const api = useApi();
  const q = query.trim();
  return useServiceQuery(q === "" ? null : queries.search(api, q, domain));
}

export function useKbCommits(domain: string | null): QueryShape<KbCommit[]> {
  return useServiceQuery(queries.commits(useApi(), domain));
}

export function useKbEntry(id: string): QueryShape<EntryResult> {
  return useServiceQuery(queries.entry(useApi(), id));
}

/** One domain's usage counters (or "unavailable" on a hub that has none). */
export function useKbUsage(domain: string): QueryShape<UsageResult> {
  return useServiceQuery(queries.usage(useApi(), domain));
}

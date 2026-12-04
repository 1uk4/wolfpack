"use client";
// Knowledge's reads, all through the SDK client (`runtime.client.api`, /v1 only). There is NO write here on purpose: the page is read-only in both modes.
// The client already points at one base URL (modes.ts): the hub, or in the desktop bundle workerd's `/direct/v1`, which serves the local mirror. So there is
// no second client and no fallback code; `useReadingLocalCopy` only tells the views to say so. Reads refetch on `kb.changed`.
import { useRuntime } from "../../../shared/app/app";
import { useLoad, type Load } from "../../../shared/app/use-load";
import type { Answer, Api } from "../../../shared/sdk";
import type { KbEntryDetail } from "../model";

const TOPIC = "kb.changed";

export function useKbApi(): Api {
	return useRuntime().client.api;
}

/** True in the desktop bundle when workerd's direct path answers: reads come from the local mirror and are read-only. */
export function useReadingLocalCopy(): boolean {
	return useRuntime().mode.mode === "direct";
}

export function useKbDomains(): { load: Load<{ id: string; name?: string }[]>; reload: () => Promise<void> } {
	const api = useKbApi();
	return useLoad("kb.domains", async () => (await api.kb.listDomains()).items);
}

export type KbHit = Answer<Api["kb"]["search"]>["hits"][number];

/** Search hits for a query (all domains the caller may read, or one). An empty query loads nothing. Not saved on the device. */
export function useKbSearch(query: string, domain: string | null): { load: Load<KbHit[]>; reload: () => Promise<void> } {
	const api = useKbApi();
	const q = query.trim();
	return useLoad(q === "" ? null : `kb.search.${domain ?? "*"}.${q}`, async () => (await api.kb.search({ body: { query: q, limit: 20, ...(domain ? { workspace: domain } : {}) } })).hits, { snapshot: false });
}

export type KbCommit = Answer<Api["kb"]["listCommits"]>["items"][number];

/** The newest commits of the KB (one domain or all), reloaded when the KB changes. */
export function useKbCommits(domain: string | null): { load: Load<KbCommit[]>; reload: () => Promise<void> } {
	const api = useKbApi();
	return useLoad(`kb.commits.${domain ?? "*"}`, async () => (await api.kb.listCommits({ query: { limit: 15, ...(domain ? { domain } : {}) } })).items, { topic: TOPIC, debounceMs: 800 });
}

export type EntryResult = { kind: "ready"; entry: KbEntryDetail } | { kind: "not_found" } | { kind: "unavailable" };

/**
 * One entry. "No such entry" and "no wolf can read the KB right now" are answers, not errors: they come back as data so the page can say which.
 * Anything else is an error state with Retry. Not saved on the device.
 */
export function useKbEntry(id: string): { load: Load<EntryResult>; reload: () => Promise<void> } {
	const api = useKbApi();
	return useLoad(`kb.entry.${id}`, async (): Promise<EntryResult> => {
		try {
			return { kind: "ready", entry: await api.kb.getEntry({ path: { id } }) };
		} catch (e) {
			const x = e as { code?: string; status?: number } | null;
			if (x?.code === "not_found" || x?.status === 404) return { kind: "not_found" };
			if (x?.code === "unavailable" || x?.code === "machine_offline" || x?.status === 503) return { kind: "unavailable" };
			throw e;
		}
	}, { topic: TOPIC, snapshot: false });
}

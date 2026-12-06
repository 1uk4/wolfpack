// Graph's service (decision 0105): the map (the KB graph plus the pack graph) and the presence snapshot that seeds the live overlay. A `graph.changed`
// event reads the map again; the event bridge keeps one read in flight and runs one more after it when an event came meanwhile, so the map shown is
// never older than the last event. The map is never kept on the device (it is large and the hub's answer is the truth). The graph's prefs (render
// settings, positions, camera, groups) are a write chain with their own read-once rules and stay in ./api/prefs.ts.
import type { QueryKey } from "@tanstack/react-query";
import type { MutationDef, QueryDef } from "../../shared/query/hooks";
import type { ServiceEvents } from "../../shared/query/event-bridge";
import type { Answer, Api, GraduationView, WorkRecordView } from "../../shared/sdk";
import { adaptGraph, type GraphData } from "./api/adapter";
import { sharedGraphPrefs, type GraphPrefs, type PositionsApi, type PrefsLike } from "./api/prefs";
import type { KbPendingItem } from "./model/live/kb-life";
import type { ThreadFact } from "./model/graduate";

export type { GraphData };
export type KbEntryView = Answer<Api["kb"]["getEntry"]>;
export type { WorkRecordView };
export type PresenceSnapshot = Answer<Api["activity"]["presence"]>;

export const keys = {
	all: ["graph"] as const,
	map: (): QueryKey => ["graph", "map"],
	record: (id: string): QueryKey => ["graph", "record", id],
	graduation: (id: string): QueryKey => ["graph", "graduation", id],
	entry: (id: string): QueryKey => ["graph", "entry", id],
	threads: (): QueryKey => ["graph", "threads"],
};

export type { GraduationView };

export const mutations = {
	/** Starts the graduation preview job for an item (the pane's Graduate). */
	previewGraduation: (api: Api): MutationDef<{ id: string }, unknown> => ({
		mutationFn: (v) => api.work.previewGraduation({ path: { id: v.id }, body: {} }),
		invalidate: (v) => [keys.graduation(v.id)],
	}),
	/** Confirms the stored preview; the item and the map change, so the pane's reads and the map are read again. */
	confirmGraduation: (api: Api): MutationDef<{ id: string; token: string }, unknown> => ({
		mutationFn: (v) => api.work.confirmGraduation({ path: { id: v.id }, body: { token: v.token } }),
		invalidate: () => [keys.all],
	}),
};

export const queries = {
	/** The thread list (the Graduate guard reads which feature threads are running). */
	threads: (api: Api): QueryDef<ThreadFact[]> => ({ queryKey: keys.threads(), queryFn: async ({ signal }) => (await api.threads.list(undefined, { signal })).items.map((t): ThreadFact => ({ id: t.id, kind: t.kind, status: t.status, closed: t.closed, boundItem: t.boundItem, boundWorkItem: t.boundWorkItem, parentThreadId: t.parentThreadId, state: t.state })) }),
	/** Where an item's graduation stands. Not kept on the device. */
	graduation: (api: Api, id: string): QueryDef<GraduationView> => ({ queryKey: keys.graduation(id), queryFn: () => api.work.graduationStatus({ path: { id } }) }),
	/** The work item the side pane shows (its plan, Record, log and children), by full id. */
	record: (api: Api, id: string): QueryDef<WorkRecordView> => ({ queryKey: keys.record(id), queryFn: ({ signal }) => api.work.getRecord({ path: { id } }, { signal }) }),
	/** The KB entry the side pane shows. */
	entry: (api: Api, id: string): QueryDef<KbEntryView> => ({ queryKey: keys.entry(id), queryFn: ({ signal }) => api.kb.getEntry({ path: { id } }, { signal }) }),
	/** One read of the map: the KB graph (what is drawn) and the pack graph (who is there). The KB graph is required; a failed pack read leaves the map without wolves instead of failing it. */
	map: (api: Api): QueryDef<GraphData> => ({
		queryKey: keys.map(),
		queryFn: async ({ signal }) => {
			const [kb, pack] = await Promise.all([api.kb.graph(undefined, { signal }), api.graph.get(undefined, { signal }).catch(() => null)]);
			return adaptGraph(kb, pack);
		},
	}),
};

/** Reads the presence snapshot that seeds the live overlay (a plain read: the overlay owns its own retry). */
export function readPresence(api: Api): Promise<PresenceSnapshot> {
	return api.activity.presence();
}

/** The curator's pending queue as the Home orbit wants it: the hub's `incoming` slice of the KB activity read. */
export async function readPending(api: Api): Promise<KbPendingItem[]> {
	const a = await api.kb.activity({ query: { limit: 1 } });
	return a.incoming.wolves.flatMap((w) => w.items.map((i) => ({ wolf: w.wolf, denTopicId: i.denTopicId, ...(i.domain ? { domain: i.domain } : {}) })));
}

export const events: ServiceEvents = {
	topics: { "graph.changed": { keys: () => [keys.map()] } },
};
export const graphEvents = events;

/** One GraphPrefs per runtime client: the positions are fetched once per runtime, so the page remounting reuses them. */
export function graphPrefsFor(client: { prefs: PrefsLike; api: { graph: PositionsApi } }): GraphPrefs {
	return sharedGraphPrefs(client, client.prefs, client.api.graph);
}

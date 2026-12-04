// Graph's service (decision 0105): the map (the KB graph plus the pack graph) and the presence snapshot that seeds the live overlay. A `graph.changed`
// event reads the map again; the event bridge keeps one read in flight and runs one more after it when an event came meanwhile, so the map shown is
// never older than the last event. The map is never kept on the device (it is large and the hub's answer is the truth). The graph's prefs (render
// settings, positions, camera, groups) are a write chain with their own read-once rules and stay in ./api/prefs.ts.
import type { QueryKey } from "@tanstack/react-query";
import type { QueryDef } from "../../shared/query/hooks";
import type { ServiceEvents } from "../../shared/query/event-bridge";
import type { Answer, Api, WorkRecordView } from "../../shared/sdk";
import { adaptGraph, type GraphData } from "./api/adapter";

export type { GraphData };
export type KbEntryView = Answer<Api["kb"]["getEntry"]>;
export type { WorkRecordView };
export type PresenceSnapshot = Answer<Api["activity"]["presence"]>;

export const keys = {
	all: ["graph"] as const,
	map: (): QueryKey => ["graph", "map"],
	record: (id: string): QueryKey => ["graph", "record", id],
	entry: (id: string): QueryKey => ["graph", "entry", id],
};

export const queries = {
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

export const events: ServiceEvents = {
	topics: { "graph.changed": { keys: () => [keys.map()] } },
};
export const graphEvents = events;

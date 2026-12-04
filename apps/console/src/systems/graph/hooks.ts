"use client";
// Graph's hooks: the only thing the graph page calls for the hub's data.
import { useCallback } from "react";
import { useRuntime } from "../../shared/app/app";
import { useServiceQuery, type QueryShape } from "../../shared/query/hooks";
import { queries, readPresence, type GraphData, type KbEntryView, type PresenceSnapshot, type WorkRecordView } from "./service";

export type { GraphData, KbEntryView, PresenceSnapshot, WorkRecordView };

/** The work item behind the pane's node (null: nothing to read). */
export function useWorkRecord(id: string | null): QueryShape<WorkRecordView> {
	const api = useRuntime().client.api;
	return useServiceQuery(id === null ? null : queries.record(api, id));
}

/** The KB entry behind the pane's node (null: nothing to read). */
export function useKbEntry(id: string | null): QueryShape<KbEntryView> {
	const api = useRuntime().client.api;
	return useServiceQuery(id === null ? null : queries.entry(api, id));
}

/** The map, kept fresh by `graph.changed`. */
export function useGraph(): QueryShape<GraphData> {
	return useServiceQuery(queries.map(useRuntime().client.api));
}

/** A stable function that reads the presence snapshot (the live overlay calls it on attach, on resync and on retry). */
export function usePresenceReader(): () => Promise<PresenceSnapshot> {
	const api = useRuntime().client.api;
	return useCallback(() => readPresence(api), [api]);
}

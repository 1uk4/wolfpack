"use client";
// Updates' calls, through the SDK client only. The page re-reads on the `updates.status` topic (the hub emits it when a machine starts an update).
import { useRuntime } from "../../../shared/app/app";
import { useLoad, type Load } from "../../../shared/app/use-load";
import type { Answer, Api, UpdatesView } from "../../../shared/sdk";

export type NotesView = Answer<Api["updates"]["notes"]>;

export function useUpdatesApi(): Api {
	return useRuntime().client.api;
}

/** The hub and each machine with what they run and the newer release. */
export function useUpdates(): { load: Load<UpdatesView>; reload: () => void } {
	const api = useUpdatesApi();
	return useLoad("updates", () => api.updates.get(), { topic: "updates.status" });
}

/** Release notes of one release; idle until `want` is set (the owner opens them), and not kept on the device. */
export function useNotes(want: { component: string; version: string } | null): { load: Load<NotesView>; reload: () => void } {
	const api = useUpdatesApi();
	return useLoad(want ? `updates.notes.${want.component}.${want.version}` : null, () => api.updates.notes({ query: { component: want?.component as "hubd", version: want?.version ?? "" } }), { snapshot: false });
}

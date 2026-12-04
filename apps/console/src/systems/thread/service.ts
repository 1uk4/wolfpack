// Thread's service (decision 0105): which source serves the threads (the hub pref `console.thread-source`), the adapter built for it, and the composer's
// plain reads and writes (the settings write, the dictation token, the draft store). Nothing here reads the route or the runtime.
// The thread list and one thread's view go through the `ThreadApi` port this builds: it carries the SSE watch (`runThreadWatch` in ./api, a stream that
// folds frames into a view and resumes from a cursor, not a cached read), so those views read through the port, not through the query cache.
import type { QueryKey } from "@tanstack/react-query";
import type { BrowserClient } from "@wolfpack/client/browser";
import type { SubagentSummary } from "@wolfpack/protocol";
import type { QueryDef } from "../../shared/query/hooks";
import type { ServiceEvents } from "../../shared/query/event-bridge";
import type { Api } from "../../shared/sdk";
import { PREF_KEYS } from "../../shared/prefs/keys";
import { createApiThreadApi, createSdkThreadApi, createSettingsWriter, selectThreadApi, threadSourceFrom, type ThreadApi, type ThreadSource } from "./api";

type Prefs = BrowserClient["prefs"];

export const keys = {
	all: ["thread"] as const,
	source: (): QueryKey => ["thread", "source"],
	/** Every thread's children (the prefix a resync invalidates). */
	allChildren: (): QueryKey => ["thread", "children"],
	children: (threadId: string): QueryKey => ["thread", "children", threadId],
};

/**
 * `thread.child-updated {threadId}` refetches that thread's children; a resync (the stream reconnected) refetches all of them.
 * No poll: nothing else announces a child change.
 */
export const events: ServiceEvents = {
	debounceMs: 300,
	topics: {
		"thread.events": {
			keys: (ev) => {
				if (ev.type === "stream.resync" || ev.type === "resync") return [keys.allChildren()];
				if (ev.type !== "thread.child-updated") return [];
				const data = ev["data"] as { threadId?: unknown } | undefined;
				const id = data?.threadId ?? ev["threadId"];
				return typeof id === "string" && id !== "" ? [keys.children(id)] : [];
			},
		},
	},
};

export const queries = {
	/** One thread's children, read through the thread port's reader. */
	children: (read: (id: string) => Promise<SubagentSummary[]>, threadId: string): QueryDef<SubagentSummary[]> => ({
		queryKey: keys.children(threadId),
		queryFn: () => read(threadId),
	}),
	/** The thread source. A hub that cannot be read means the SDK source. Read once per session: the pref is a switch an owner flips by hand. */
	source: (prefs: Prefs): QueryDef<ThreadSource> => ({
		queryKey: keys.source(),
		queryFn: async () => {
			try {
				return threadSourceFrom((await prefs.read(PREF_KEYS.threadSource)).value);
			} catch {
				return "sdk";
			}
		},
	}),
};

/** The adapter for a source. */
export function threadApiFor(source: ThreadSource, api: Api): ThreadApi {
	return selectThreadApi(source, { sdk: createSdkThreadApi(api), api: createApiThreadApi() });
}

/** Saves a thread's tier and/or auto-ship. */
export function settingsWriterFor(api: Api): ReturnType<typeof createSettingsWriter> {
	return createSettingsWriter(api);
}

/** A fresh speech-to-text token for dictation. */
export async function mintSttToken(api: Api): Promise<string> {
	return (await api.stt.token()).token;
}

/** The composer's draft store (the hub pref `console.composer-drafts`). */
export function draftPortFor(prefs: Prefs): { read: () => Promise<unknown>; write: (v: unknown) => Promise<void> } {
	return {
		read: async () => (await prefs.read(PREF_KEYS.composerDrafts)).value,
		write: (v) => prefs.write(PREF_KEYS.composerDrafts, v),
	};
}

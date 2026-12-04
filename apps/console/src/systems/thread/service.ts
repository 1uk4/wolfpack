// Thread's service (decision 0105): which source serves the threads (the hub pref `console.thread-source`), the adapter built for it, and the composer's
// plain reads and writes (the settings write, the dictation token, the draft store). Nothing here reads the route or the runtime.
// The thread list and one thread's view go through the `ThreadApi` port this builds: it carries the SSE watch (`runThreadWatch` in ./api, a stream that
// folds frames into a view and resumes from a cursor, not a cached read), so those views read through the port, not through the query cache.
import type { QueryKey } from "@tanstack/react-query";
import { V1ClientError, type BrowserClient } from "@wolfpack/client/browser";
import type { ThreadCost, ThreadGit } from "@wolfpack/protocol";
import type { ServiceEvents } from "../../shared/query/event-bridge";
import type { QueryDef } from "../../shared/query/hooks";
import type { Api } from "../../shared/sdk";
import { PREF_KEYS } from "../../shared/prefs/keys";
import { createApiThreadApi, createSdkThreadApi, createSettingsWriter, selectThreadApi, threadSourceFrom, type ThreadApi, type ThreadSource } from "./api";

type Prefs = BrowserClient["prefs"];

export const keys = {
	all: ["thread"] as const,
	source: (): QueryKey => ["thread", "source"],
	git: (id: string): QueryKey => ["thread", id, "git"],
	cost: (id: string): QueryKey => ["thread", id, "cost"],
};

/** The cost read once more this long after a turn ends: the usage ledger lands a moment after the turn. */
export const COST_SETTLE_MS = 6000;

/** A thread the server does not know reads as "nothing to show", not as an error. */
const orGone = async <T,>(read: () => Promise<T>): Promise<T | null> => {
	try { return await read(); } catch (e) { if (e instanceof V1ClientError && e.code === "not_found") return null; throw e; }
};

/** The git row of one thread: null when it has no worktree or is unknown. */
export const gitQuery = (api: Api, id: string): QueryDef<ThreadGit | null> => ({
	queryKey: keys.git(id),
	staleTime: 5000,
	queryFn: async ({ signal }) => {
		const row = await orGone(() => api.threads.git({ path: { id } }, { signal }));
		return row !== null && "worktree" in row ? null : row;
	},
});

/** The usage totals of one thread: null when the server does not know it. */
export const costQuery = (api: Api, id: string): QueryDef<ThreadCost | null> => ({
	queryKey: keys.cost(id),
	queryFn: ({ signal }) => orGone(() => api.threads.cost({ path: { id } }, { signal })),
});

/** A thread event about one thread refreshes its git row (focus, cards and children change what the workspace shows). A resync refreshes every thread's. */
export const events: ServiceEvents = {
	topics: { "thread.events": { keys: (ev) => (typeof ev["threadId"] === "string" ? [keys.git(ev["threadId"])] : [["thread"]]) } },
};

export const queries = {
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

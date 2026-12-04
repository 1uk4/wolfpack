// Thread's service (decision 0105): which source serves the threads (the hub pref `console.thread-source`), the adapter built for it, and the composer's
// plain reads and writes (the settings write, the dictation token, the draft store). Nothing here reads the route or the runtime.
// The thread list and one thread's view go through the `ThreadApi` port this builds: it carries the SSE watch (`runThreadWatch` in ./api, a stream that
// folds frames into a view and resumes from a cursor, not a cached read), so those views read through the port, not through the query cache.
import type { QueryKey } from "@tanstack/react-query";
import type { BrowserClient } from "@wolfpack/client/browser";
import type { SubagentSummary } from "@wolfpack/protocol";
import type { EventRule, ServiceEvents } from "../../shared/query/event-bridge";
import type { MutationDef, QueryDef } from "../../shared/query/hooks";
import type { Api } from "../../shared/sdk";
import { PREF_KEYS } from "../../shared/prefs/keys";
import { createApiThreadApi, createSdkThreadApi, createSettingsWriter, selectThreadApi, threadSourceFrom, type ThreadApi, type ThreadSource } from "./api";

type Prefs = BrowserClient["prefs"];

export const keys = {
	all: ["thread"] as const,
	source: (): QueryKey => ["thread", "source"],
	/** One thread's detail (the page's view of it); a submitted card refreshes it. */
	detail: (id: string): QueryKey => ["thread", id, "detail"],
	/** Every card of one thread. */
	cards: (id: string): QueryKey => ["thread", id, "card"],
	/** One paged ask: its page, saved answers, drafts and note. */
	card: (id: string, cardId: string): QueryKey => ["thread", id, "card", cardId],
	/** Every thread's children (the prefix a resync invalidates). */
	allChildren: (): QueryKey => ["thread", "children"],
	children: (threadId: string): QueryKey => ["thread", "children", threadId],
};

type Threads = Api["threads"];
type BodyOf<K extends keyof Threads> = Parameters<Threads[K]>[0] extends { body?: infer B } ? NonNullable<B> : never;
export type SaveCardPageInput = { page: number; body: BodyOf<"saveCardPage"> };
export type BindCardTextInput = { qid: string; body: BodyOf<"bindCardText"> };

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
	/** The ask session of one paged card, kept on the wolf. */
	card: (api: Api, id: string, cardId: string): QueryDef<Awaited<ReturnType<Threads["getCard"]>>> => ({
		queryKey: keys.card(id, cardId),
		queryFn: () => api.threads.getCard({ path: { id, callId: cardId } }),
	}),
};

/** The paged ask's writes. Each refreshes the card; a submit also refreshes the thread (the next turn starts); a refused write reads the card again (409: the questions changed). */
export const mutations = {
	savePage: (api: Api, id: string, cardId: string): MutationDef<SaveCardPageInput, unknown> => ({
		mutationFn: (v) => api.threads.saveCardPage({ path: { id, callId: cardId, page: String(v.page) }, body: v.body }),
		invalidate: () => [keys.card(id, cardId)],
		invalidateOnError: () => [keys.card(id, cardId)],
	}),
	note: (api: Api, id: string, cardId: string): MutationDef<BodyOf<"putCardNote">, unknown> => ({
		mutationFn: (body) => api.threads.putCardNote({ path: { id, callId: cardId }, body }),
		invalidate: () => [keys.card(id, cardId)],
		invalidateOnError: () => [keys.card(id, cardId)],
	}),
	bindText: (api: Api, id: string, cardId: string): MutationDef<BindCardTextInput, unknown> => ({
		mutationFn: (v) => api.threads.bindCardText({ path: { id, callId: cardId, qid: v.qid }, body: v.body }),
		invalidate: () => [keys.card(id, cardId)],
		invalidateOnError: () => [keys.card(id, cardId)],
	}),
	submit: (api: Api, id: string, cardId: string): MutationDef<BodyOf<"submitCard">, unknown> => ({
		mutationFn: (body) => api.threads.submitCard({ path: { id, callId: cardId }, body }),
		invalidate: () => [keys.card(id, cardId), keys.detail(id)],
		invalidateOnError: () => [keys.card(id, cardId)],
	}),
};

/** `card-pending` is `{type, card: PendingCard}` (the ids live on the card); `card-settled` has `threadId` and `callId` on top. A frame naming no thread is ignored. */
const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
const cardRule: EventRule = {
	keys: (ev) => {
		const card = typeof ev["card"] === "object" && ev["card"] !== null ? (ev["card"] as Record<string, unknown>) : {};
		const tid = str(ev["threadId"]) ?? str(card["threadId"]);
		if (tid === undefined) return [];
		const callId = str(ev["callId"]) ?? str(card["callId"]);
		return [callId === undefined ? keys.cards(tid) : keys.card(tid, callId)];
	},
};

/** `thread.child-updated {threadId}` refetches that thread's children; a resync (the stream reconnected) refetches all of them. No poll. */
const childrenRule: EventRule = {
	keys: (ev) => {
		if (ev.type === "stream.resync" || ev.type === "resync") return [keys.allChildren()];
		if (ev.type !== "thread.child-updated") return [];
		const data = ev["data"] as { threadId?: unknown } | undefined;
		const id = data?.threadId ?? ev["threadId"];
		return typeof id === "string" && id !== "" ? [keys.children(id)] : [];
	},
};

/** A card raised or settled on a thread reads that thread's cards again; a child update or resync reads the children again. */
export const events: ServiceEvents = {
	debounceMs: 300,
	topics: { "thread.events": { keys: (ev) => [...(cardRule.keys?.(ev) ?? []), ...(childrenRule.keys?.(ev) ?? [])] } },
};
export const threadEvents = events;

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

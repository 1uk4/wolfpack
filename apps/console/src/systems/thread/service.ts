// Thread's service (decision 0105): the SDK thread adapter, and the composer's
// plain reads and writes (the settings write, the dictation token, the draft store). Nothing here reads the route or the runtime.
// The thread list and one thread's view go through the `ThreadApi` port this builds: it carries the SSE watch (`runThreadWatch` in ./api, a stream that
// folds frames into a view and resumes from a cursor, not a cached read), so those views read through the port, not through the query cache.
import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { V1ClientError, type BrowserClient } from "@wolfpack/client/browser";
import type { SubagentSummary, ThreadCost, ThreadCostSplit, ThreadGit, ThreadModel } from "@wolfpack/protocol";
import type { EventRule, ServiceEvents } from "../../shared/query/event-bridge";
import type { MutationDef, QueryDef } from "../../shared/query/hooks";
import type { WorkRecordResponse } from "@wolfpack/client";
import type { Api } from "../../shared/sdk";
import { PREF_KEYS } from "../../shared/prefs/keys";
import { createSettingsWriter, sharedThreadApi, type ThreadApi } from "./api";
import { mayHaveLiveChild } from "./model/children";

type Prefs = BrowserClient["prefs"];

export const keys = {
  all: ["thread"] as const,
  /** One thread's detail (the page's view of it); a submitted card refreshes it. */
  detail: (id: string): QueryKey => ["thread", id, "detail"],
  /** Every card of one thread. */
  cards: (id: string): QueryKey => ["thread", id, "card"],
  /** One paged ask: its page, saved answers, drafts and note. */
  card: (id: string, cardId: string): QueryKey => ["thread", id, "card", cardId],
  /** Every thread's children (the prefix a resync invalidates). */
  allChildren: (): QueryKey => ["thread", "children"],
  children: (threadId: string): QueryKey => ["thread", "children", threadId],
  git: (id: string): QueryKey => ["thread", id, "git"],
  cost: (id: string): QueryKey => ["thread", id, "cost"],
  costSplit: (id: string): QueryKey => ["thread", id, "cost", "split"],
  /** One bound work item's record (feature progress). */
  workRecord: (workId: string): QueryKey => ["thread", "work-record", workId],
  /** One thread's model (stored, effective, fallback). */
  model: (id: string): QueryKey => ["thread", id, "model"],
};

/** The cost read once more this long after a turn ends: the usage ledger lands a moment after the turn. */
export const COST_SETTLE_MS = 6000;

/** A thread the server does not know reads as "nothing to show", not as an error. */
const orGone = async <T>(read: () => Promise<T>): Promise<T | null> => {
  try {
    return await read();
  } catch (e) {
    if (e instanceof V1ClientError && e.code === "not_found") return null;
    throw e;
  }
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

export const costSplitQuery = (api: Api, id: string): QueryDef<ThreadCostSplit | null> => ({
  queryKey: keys.costSplit(id),
  queryFn: ({ signal }) => orGone(() => api.threads.costSplit({ path: { id } }, { signal })),
});

type Threads = Api["threads"];
type BodyOf<K extends keyof Threads> = Parameters<Threads[K]>[0] extends { body?: infer B } ? NonNullable<B> : never;
export type SaveCardPageInput = { page: number; body: BodyOf<"saveCardPage"> };
export type BindCardTextInput = { qid: string; body: BodyOf<"bindCardText"> };

/** A work record by id (null: gone). Feature progress reads the bound item, then its feature. */
export const workRecordQuery = (api: Api, workId: string): QueryDef<WorkRecordResponse | null> => ({
  queryKey: keys.workRecord(workId),
  staleTime: 15_000,
  queryFn: ({ signal }) => orGone(() => api.work.getRecord({ path: { id: workId } }, { signal })) as Promise<WorkRecordResponse | null>,
});

/** The feature thread bound to a feature work item (its id and wolf), or null when none is listed. Read from the thread list, not from Work. */
export const featureThreadQuery = (api: Api, featureId: string): QueryDef<{ id: string; wolf: string } | null> => ({
  queryKey: ["thread", "feature-thread", featureId],
  staleTime: 15_000,
  queryFn: async ({ signal }) => {
    const page = await api.threads.list({ query: { limit: 200 } }, { signal });
    const hit = page.items.find((t) => t.kind === "feature" && t.boundWorkItem === featureId);
    return hit ? { id: hit.id, wolf: hit.wolf } : null;
  },
});

export const queries = {
  /** One thread's model: GET /v1/threads/:id/model. */
  threadModel: (api: Api, id: string): QueryDef<ThreadModel> => ({
    queryKey: keys.model(id),
    queryFn: ({ signal }) => api.threads.getModel({ path: { id } }, { signal }),
  }),
  /** One thread's children, read through the thread port's reader. */
  children: (read: (id: string) => Promise<SubagentSummary[]>, threadId: string): QueryDef<SubagentSummary[]> => ({
    queryKey: keys.children(threadId),
    queryFn: () => read(threadId),
  }),
  /** The ask session of one paged card, kept on the wolf. */
  card: (api: Api, id: string, cardId: string): QueryDef<Awaited<ReturnType<Threads["getCard"]>>> => ({
    queryKey: keys.card(id, cardId),
    queryFn: () => api.threads.getCard({ path: { id, callId: cardId } }),
  }),
};

/** The paged ask's writes. Each refreshes the card; a submit also refreshes the thread (the next turn starts); a refused write reads the card again (409: the questions changed). */
export const mutations = {
  /** Pins the thread to a model, or null for the wolf's default. */
  setModel: (api: Api, id: string): MutationDef<ThreadModel, ThreadModel> => ({
    mutationFn: (body) => api.threads.setModel({ path: { id }, body }),
    invalidate: () => [keys.model(id)],
  }),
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
  /** Skips a card of another thread (the v1 skip op takes the card's own thread id). */
  skip: (api: Api, id: string, cardId: string): MutationDef<void, unknown> => ({
    mutationFn: () => api.threads.skipCard({ path: { id, callId: cardId } }),
    invalidate: () => [keys.card(id, cardId), keys.detail(id)],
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

export const dropFirstRead = (client: QueryClient, queryKey: QueryKey): Promise<void> =>
  client.cancelQueries({ queryKey, predicate: (q) => q.state.data === undefined });

/** `thread.child-updated {threadId}` refetches that thread's children; a resync (the stream reconnected) refetches all of them. No poll. */
const childrenRule: EventRule = {
  keys: (ev, client) => {
    const changed = (queryKey: QueryKey): QueryKey[] => {
      if (client) void dropFirstRead(client, queryKey);
      return [queryKey];
    };
    if (ev.type === "stream.resync" || ev.type === "resync") return changed(keys.allChildren());
    if (ev.type !== "thread.child-updated") return [];
    const data = ev["data"] as { threadId?: unknown } | undefined;
    const id = data?.threadId ?? ev["threadId"];
    return typeof id === "string" && id !== "" ? changed(keys.children(id)) : [];
  },
};

/** A frame about one thread refreshes its git row. A resync names no thread, so it takes the `["thread"]` prefix (git, cost and children of every thread): the bridge only takes exact key prefixes. */
const gitRule: EventRule = {
  keys: (ev) => {
    if (ev.type === "stream.resync" || ev.type === "resync") return [keys.all];
    const id = str(ev["threadId"]);
    return id === undefined ? [] : [keys.git(id)];
  },
};

/** `thread.changed {threadId}` (hub, coalesced): the thread's detail, git row and cost are read again, and its children unless all are settled. */
const changedRule: EventRule = {
  keys: (ev, client) => {
    if (ev.type !== "thread.changed") return [];
    const data = ev["data"] as { threadId?: unknown } | undefined;
    const id = str(data?.threadId) ?? str(ev["threadId"]);
    if (id === undefined) return [];
    const children = mayHaveLiveChild(client?.getQueryData(keys.children(id))) ? [keys.children(id)] : [];
    return [keys.detail(id), ...children, keys.git(id), keys.cost(id)];
  },
};

/** Any `work.*` event (`work.updated`, `work.stage-changed`, …; topic work.items): every cached work record is read again. Not narrowed to `itemId`: a task change also changes its feature's record (progress), and the event carries no feature id. The `["thread","work-record"]` prefix matches `keys.workRecord(id)` for every id. */
const workRule: EventRule = {
  keys: (ev) => {
    // A graduation or approval retires the item bound to a thread: header, chips, feature-thread lookup and records all change, so the whole `["thread"]` prefix reads again.
    if (ev.type === "work.graduated" || ev.type === "request.decided") return [keys.all];
    return ev.type.startsWith("work.") || ev.type === "stream.resync" ? [["thread", "work-record"]] : [];
  },
};

/** A card raised or settled on a thread reads its cards again; a child update, a git-relevant frame or a resync reads the children and git again. */
export const events: ServiceEvents = {
  debounceMs: 300,
  topics: {
    "work.items": workRule,
    "thread.events": {
      keys: (ev, client) => [
        ...(cardRule.keys?.(ev, client) ?? []),
        ...(childrenRule.keys?.(ev, client) ?? []),
        ...(changedRule.keys?.(ev, client) ?? []),
        ...(gitRule.keys?.(ev, client) ?? []),
      ],
    },
  },
};
export const threadEvents = events;

/** The thread adapter: every read and the watch go through the v1 SDK; one instance per client. */
export function threadApiFor(api: Api): ThreadApi {
  return sharedThreadApi(api);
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

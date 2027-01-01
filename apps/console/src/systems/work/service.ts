// Work's service (decision 0105): query keys, queries, mutations and the events table, over the SDK's `/v1` client. Nothing here reads the route,
// the runtime or a module variable: the api and every id come in as parameters, so two panes can show two items at once.
// Views never import this; they use hooks.ts.
import type { QueryKey } from "@tanstack/react-query";
import type { MutationDef, QueryDef } from "../../shared/query/hooks";
import type { ServiceEvents } from "../../shared/query/event-bridge";
import type { Api, ApprovalRow, DirectGraduateBody, DirectGraduateView, GraduationView, WorkItemView, WorkRecordView, WorkRow } from "../../shared/sdk";
import { itemFields } from "./model";

const PAGE = 200;
/** A list follows the hub's cursor page by page; this many pages is the cap (4000 items). */
const MAX_PAGES = 20;

export interface WorkspaceOption {
  id: string;
  label: string;
}
export interface WorkList {
  items: WorkRow[];
  /** The cap stopped the paging: there are more items than shown. */ truncated: boolean;
}
export interface WorkListFilter {
  /** Also graduated and archived items. */ retired: boolean;
}
export interface WorkDetail {
  item: WorkItemView["item"];
  body: string | null;
  etag: string | null;
  record: WorkRecordView | null;
  /** The Record could not be read (anything but "no Record yet"): shown inline. */
  recordError: string | null;
  children: WorkRow[];
  /** The item has more children than were loaded. */
  childrenTruncated: boolean;
  /** The items this one depends on, as far as the hub answered. */
  deps: WorkRow[];
}

/** Every key starts with "work", so `keys.all` invalidates the whole system. */
export const keys = {
  all: ["work"] as const,
  workspaces: (): QueryKey => ["work", "workspaces"],
  /** Every list of every workspace. */
  allLists: (): QueryKey => ["work", "list"],
  /** Lists of one workspace: `lists(ws)` is the prefix of every filter's list. */
  lists: (workspace: string): QueryKey => ["work", "list", workspace],
  list: (workspace: string, filter: WorkListFilter): QueryKey => ["work", "list", workspace, { retired: filter.retired }],
  moves: (workspace: string): QueryKey => ["work", "moves", workspace],
  allMoves: (): QueryKey => ["work", "moves"],
  allItems: (): QueryKey => ["work", "item"],
  item: (id: string): QueryKey => ["work", "item", id],
  requests: (): QueryKey => ["work", "requests"],
  graduation: (id: string): QueryKey => ["work", "graduation", id],
  wolves: (): QueryKey => ["work", "wolves"],
};

type ListQuery = NonNullable<Parameters<Api["work"]["list"]>[0]>["query"];

/** Every row of a query (summary rows), following the cursor. An aborted `signal` ends the loop with the abort reason. */
async function listAll(api: Api, query: NonNullable<ListQuery>, signal?: AbortSignal): Promise<WorkList> {
  const items: WorkRow[] = [];
  let cursor: string | undefined;
  for (let n = 0; n < MAX_PAGES; n++) {
    // An aborted run (the last view left, or the query was cancelled) is not a short list: throw the reason so nothing partial is cached.
    signal?.throwIfAborted();
    // The hub pages GET /v1/work: `{items, next}`, `next` null on the last page.
    const page = await api.work.list({ query: { ...query, fields: "summary", limit: PAGE, ...(cursor ? { cursor } : {}) } }, signal ? { signal } : undefined);
    items.push(...page.items);
    if (!page.next) return { items, truncated: false };
    cursor = page.next;
  }
  return { items, truncated: true };
}

export const queries = {
  workspaces: (api: Api): QueryDef<WorkspaceOption[]> => ({
    queryKey: keys.workspaces(),
    queryFn: async () => (await api.workspaces.list()).items.map((w) => ({ id: w.id, label: w.label ?? w.name })),
    meta: { persist: true },
  }),
  /**
   * Every item of a workspace (summary rows). `retired` also loads graduated and archived ones. The stage and assignee filters stay in the browser on
   * purpose: the tree keeps a parent whose child matches, and a server filter would drop it. The live list is kept on the device for offline reading.
   */
  list: (api: Api, workspace: string, filter: WorkListFilter): QueryDef<WorkList> => ({
    queryKey: keys.list(workspace, filter),
    queryFn: ({ signal }) => listAll(api, { workspace, archived: filter.retired ? "1" : "0" }, signal),
    // Only the live list is kept on the device. The list with graduated and archived items is larger and read rarely.
    meta: { persist: !filter.retired },
  }),
  /** One item with its working document, Record, children and dependencies. Not kept on the device: the document and the Record can be long and private. */
  item: (api: Api, id: string): QueryDef<WorkDetail> => ({
    queryKey: keys.item(id),
    queryFn: async ({ signal }) => {
      const o = { signal };
      const got = await api.work.get({ path: { id } }, o);
      const { dependsOn } = itemFields(got.item);
      const [record, kids, deps] = await Promise.all([
        api.work.getRecord({ path: { id } }, o).then(
          (r) => ({ record: r, error: null as string | null }),
          (e: unknown) =>
            (e as { code?: string } | null)?.code === "not_found"
              ? { record: null, error: null }
              : { record: null, error: e instanceof Error ? e.message : "The Record could not be read." },
        ),
        listAll(api, { partOf: id, archived: "1" }, signal).catch((e: unknown) => {
          if (signal.aborted) throw e;
          return { items: [] as WorkRow[], truncated: false };
        }),
        dependsOn.length > 0
          ? api.work
              .list({ query: { ids: dependsOn.join(","), fields: "summary", archived: "1" } }, o)
              .then((p) => p.items)
              .catch((e: unknown) => {
                if (signal.aborted) throw e;
                return [] as WorkRow[];
              })
          : Promise.resolve([] as WorkRow[]),
      ]);
      return {
        item: got.item,
        body: got.body ?? null,
        etag: got.etag ?? null,
        record: record.record,
        recordError: record.error,
        children: kids.items,
        childrenTruncated: kids.truncated,
        deps,
      };
    },
  }),
  /** Every row of a workspace, for the "Move to" choices. */
  moves: (api: Api, workspace: string): QueryDef<WorkList> => ({
    queryKey: keys.moves(workspace),
    queryFn: ({ signal }) => listAll(api, { workspace }, signal),
  }),
  /** The pending approval requests (archive, graduate, reassign, conflict). */
  requests: (api: Api): QueryDef<ApprovalRow[]> => ({
    queryKey: keys.requests(),
    queryFn: async () =>
      (await api.work.listRequests({ query: { include: "message" } })).requests.filter(
        (r): r is ApprovalRow => r.kind !== "tool_call" && r.status === "pending",
      ),
  }),
  /** Where an item's graduation stands. Not kept on the device: a stored preview would look current offline. */
  graduation: (api: Api, id: string): QueryDef<GraduationView> => ({
    queryKey: keys.graduation(id),
    queryFn: () => api.work.graduationStatus({ path: { id } }),
  }),
  wolves: (api: Api): QueryDef<string[]> => ({
    queryKey: keys.wolves(),
    queryFn: async () => (await api.wolves.list()).items.filter((w) => w.status !== "retired").map((w) => w.name),
  }),
};

/** A write that lost to a newer one, or that the hub refused as a conflict: the screen is out of date. */
const STALE: readonly string[] = ["precondition_failed", "conflict"];
const staleKeys = (id: string, e: { code: string }): readonly QueryKey[] => (STALE.includes(e.code) ? [keys.item(id)] : []);

/** What a write to one item changes: the item, and every list (a row or a tree position moved). */
const itemAndLists = (id: string): readonly QueryKey[] => [keys.item(id), keys.allLists()];

export interface UpdateVars {
  id: string;
  /** The etag the page loaded; the hub answers 412 when it moved on. */ etag: string;
  body: Parameters<Api["work"]["update"]>[0]["body"];
}

export interface WriteResult {
  item: Record<string, unknown>;
  etag: string | undefined;
  reassigned: { id: string; from: string | null; to: string }[] | undefined;
}
/** Reads the etag of an item the page already holds (the hook passes a cache lookup; the service keeps no state). */
export type CachedEtag = (id: string) => string | null | undefined;

/** One single-field PATCH with the item's current etag: the cached one, else a GET. A stale etag is refetched and the write retried once. */
async function patchOnce(api: Api, id: string, body: UpdateVars["body"], cached?: CachedEtag): Promise<WriteResult> {
  const fresh = async () => (await api.work.get({ path: { id } })).etag;
  let etag = cached?.(id) ?? (await fresh());
  for (let attempt = 0; ; attempt++) {
    if (!etag) throw new Error("The item has no etag to write against.");
    try {
      const r = await api.work.update({ path: { id }, body }, { ifMatch: etag });
      return { item: r.item as Record<string, unknown>, etag: r.etag, reassigned: r.reassigned };
    } catch (e) {
      if (attempt === 0 && (e as { code?: string } | null)?.code === "precondition_failed") {
        etag = await fresh();
        continue;
      }
      throw e;
    }
  }
}

export const mutations = {
  /** Open a feature's thread on a wolf (idempotent: the same feature returns the same thread), or reopen one the owner closed. Resolves with the thread id. */
  openThread: (api: Api): MutationDef<{ wolf: string; workItemId: string; reopen?: string }, string> => ({
    mutationFn: async (v) =>
      v.reopen
        ? (await api.threads.update({ path: { id: v.reopen }, body: { closed: false } })).id
        : (await api.threads.create({ body: { kind: "feature", workItemId: v.workItemId, wolf: v.wolf } })).id,
  }),
  /** Give an item to a wolf (a `{assignee}` patch). */
  assign: (api: Api, cached?: CachedEtag): MutationDef<{ id: string; wolf: string }, WriteResult> => ({
    mutationFn: (v) => patchOnce(api, v.id, { assignee: v.wolf }, cached),
    invalidate: (v) => itemAndLists(v.id),
    invalidateOnError: (v, e) => staleKeys(v.id, e),
  }),
  /** Move an item under `to`, or to the top level with `null` (a `{moveTo}` patch; the hierarchy rules stay the hub's). */
  move: (api: Api, cached?: CachedEtag): MutationDef<{ id: string; to: string | null }, WriteResult> => ({
    mutationFn: (v) => patchOnce(api, v.id, { moveTo: v.to }, cached),
    invalidate: (v) => [...itemAndLists(v.id), keys.allMoves()],
    invalidateOnError: (v, e) => staleKeys(v.id, e),
  }),
  update: (api: Api): MutationDef<UpdateVars, unknown> => ({
    mutationFn: (v) => api.work.update({ path: { id: v.id }, body: v.body }, { ifMatch: v.etag }),
    // A move changes the "Move to" choices too.
    invalidate: (v) => [...itemAndLists(v.id), ...("moveTo" in v.body ? [keys.allMoves()] : [])],
    invalidateOnError: (v, e) => staleKeys(v.id, e),
  }),
  /** Start (hold) an item. */
  hold: (api: Api): MutationDef<{ id: string; etag: string }, unknown> => ({
    mutationFn: (v) => api.work.hold({ path: { id: v.id } }, { ifMatch: v.etag }),
    invalidate: (v) => itemAndLists(v.id),
    invalidateOnError: (v, e) => staleKeys(v.id, e),
  }),
  unhold: (api: Api): MutationDef<{ id: string; etag: string }, unknown> => ({
    mutationFn: (v) => api.work.unhold({ path: { id: v.id } }, { ifMatch: v.etag }),
    invalidate: (v) => itemAndLists(v.id),
    invalidateOnError: (v, e) => staleKeys(v.id, e),
  }),
  /** Approve or reject a pending request. A 409 reads "Already settled" only when the request is no longer pending; any other conflict keeps the hub's text. */
  decide: (api: Api): MutationDef<{ rid: string; decision: "approve" | "reject" }, unknown> => ({
    mutationFn: (v) =>
      settle(api, v.rid, () =>
        v.decision === "approve" ? api.work.approveRequest({ path: { rid: v.rid } }) : api.work.rejectRequest({ path: { rid: v.rid }, body: {} }),
      ),
    // The request itself, and what an approval may have done to any item (archive, reassign, graduate).
    invalidate: () => [keys.requests(), keys.allItems(), keys.allLists()],
    invalidateOnError: () => [keys.requests()],
  }),
  /** Approve or reject many pending requests in one call; each id answers on its own, so a failed one never blocks the rest. */
  decideMany: (api: Api): MutationDef<{ decisions: { id: string; action: "approve" | "reject" }[] }, DecideManyResult> => ({
    mutationFn: (v) => api.work.decideRequests({ body: v }),
    invalidate: () => [keys.requests(), keys.allItems(), keys.allLists()],
    invalidateOnError: () => [keys.requests()],
  }),
  previewGraduation: (api: Api): MutationDef<{ id: string }, unknown> => ({
    mutationFn: (v) => api.work.previewGraduation({ path: { id: v.id }, body: {} }),
    invalidate: (v) => [keys.graduation(v.id)],
  }),
  /** Owner only: send the set and archive the item at once; `via` says where the owner approved (a card, the Work page, the graph). */
  graduateDirect: (api: Api): MutationDef<{ id: string } & DirectGraduateBody, DirectGraduateView> => ({
    mutationFn: ({ id, ...body }) => api.work.graduateDirect({ path: { id }, body }),
    invalidate: (v) => [keys.graduation(v.id), ...itemAndLists(v.id), keys.requests()],
  }),
  confirmGraduation: (api: Api): MutationDef<{ id: string; token: string }, GraduationView> => ({
    mutationFn: (v) => api.work.confirmGraduation({ path: { id: v.id }, body: { token: v.token } }),
    invalidate: (v) => [keys.graduation(v.id), ...itemAndLists(v.id), keys.requests()],
  }),
};

/** One id's answer in a batch decision. */
export type DecideManyResult = { results: ({ id: string; ok: true } | { id: string; ok: false; error: { code: string; message: string } })[] };

async function settle(api: Api, rid: string, fn: () => Promise<unknown>): Promise<unknown> {
  try {
    return await fn();
  } catch (e) {
    if ((e as { code?: string } | null)?.code === "conflict") {
      const still = await api.work.listRequests({ query: { include: "message" } }).then(
        (l) => l.requests.some((r) => r.id === rid && r.status === "pending"),
        () => true,
      );
      if (!still) throw new Error("Already settled by someone else.");
    }
    throw e;
  }
}

/** The ids an event names: `itemId` in its data (v1 envelope) or at the top level. */
const itemIdOf = (ev: { [k: string]: unknown }): string | undefined => {
  const data = ev["data"] as { itemId?: unknown } | undefined;
  const id = data?.itemId ?? ev["itemId"];
  return typeof id === "string" && id !== "" ? id : undefined;
};

/**
 * Hub topic to what changes. A `work.*` or `request.*` event can change the lists, the requests and the item it names (or every open item when it
 * names none, and on a resync). Not the workspaces, the wolves or the move choices: those change with other events. The 800 ms debounce is what the
 * old loader used for this topic. The hub filters events by subscription, so no ids are named here.
 */
export const events: ServiceEvents = {
  debounceMs: 800,
  topics: {
    "work.items": {
      keys: (ev) => {
        const id = itemIdOf(ev);
        if (ev.type === "work.graduated" || ev.type === "request.decided") {
          // The event names no parent, so every open item refetches (the parent's children and progress change too); the graph keys are the graph system's (its `keys.all`).
          return [keys.allLists(), keys.requests(), keys.allItems(), ...(id ? [keys.graduation(id)] : []), ["graph"]];
        }
        return [keys.allLists(), keys.requests(), ...(id ? [keys.item(id), keys.graduation(id)] : [keys.allItems()])];
      },
    },
  },
};
export const workEvents = events;

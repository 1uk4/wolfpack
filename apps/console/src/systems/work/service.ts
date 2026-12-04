// Work's service (decision 0105): query keys, queries, mutations and the events table, over the SDK's `/v1` client. Nothing here reads the route,
// the runtime or a module variable: the api and every id come in as parameters, so two panes can show two items at once.
// Views never import this; they use hooks.ts.
import type { QueryKey } from "@tanstack/react-query";
import type { MutationDef, QueryDef } from "../../shared/data/hooks";
import type { ServiceEvents } from "../../shared/data/event-bridge";
import type { Api, ApprovalRow, GraduationView, WorkItemView, WorkRecordView, WorkRow } from "../../shared/sdk";
import { itemFields } from "./model";

const PAGE = 200;
/** A list follows the hub's cursor page by page; this many pages is the cap (4000 items). */
const MAX_PAGES = 20;

export interface WorkspaceOption { id: string; label: string }
export interface WorkList { items: WorkRow[]; /** The cap stopped the paging: there are more items than shown. */ truncated: boolean }
export interface WorkListFilter { /** Also graduated and archived items. */ retired: boolean }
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
	/** Lists of one workspace: `lists(ws)` is the prefix of every filter's list. */
	lists: (workspace: string): QueryKey => ["work", "list", workspace],
	list: (workspace: string, filter: WorkListFilter): QueryKey => ["work", "list", workspace, { retired: filter.retired }],
	moves: (workspace: string): QueryKey => ["work", "moves", workspace],
	item: (id: string): QueryKey => ["work", "item", id],
	requests: (): QueryKey => ["work", "requests"],
	graduation: (id: string): QueryKey => ["work", "graduation", id],
	wolves: (): QueryKey => ["work", "wolves"],
};

type ListQuery = NonNullable<Parameters<Api["work"]["list"]>[0]>["query"];

/** Every row of a query (summary rows), following the cursor.  aborted (the last view left) ends the loop. */
async function listAll(api: Api, query: NonNullable<ListQuery>, signal?: AbortSignal): Promise<WorkList> {
	const items: WorkRow[] = [];
	let cursor: string | undefined;
	for (let n = 0; n < MAX_PAGES; n++) {
		if (signal?.aborted) return { items, truncated: false };
		// TODO(PR1 work-wolfpack-SjKS2J2): server-side paging. This loop already speaks the final `{items, next}` cursor page; until PR1 merges the hub may answer the whole set in one page (next null), which this handles too.
		const page = await api.work.list({ query: { ...query, fields: "summary", limit: PAGE, ...(cursor ? { cursor } : {}) } });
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
	 * purpose: the tree keeps a parent whose child matches, and a server filter would drop it. Kept on the device for offline reading.
	 */
	list: (api: Api, workspace: string, filter: WorkListFilter): QueryDef<WorkList> => ({
		queryKey: keys.list(workspace, filter),
		queryFn: ({ signal }) => listAll(api, { workspace, archived: filter.retired ? "1" : "0" }, signal),
		meta: { persist: true },
	}),
	/** One item with its working document, Record, children and dependencies. Not kept on the device: the document and the Record can be long and private. */
	item: (api: Api, id: string): QueryDef<WorkDetail> => ({
		queryKey: keys.item(id),
		queryFn: async () => {
			const got = await api.work.get({ path: { id } });
			const { dependsOn } = itemFields(got.item);
			const [record, kids, deps] = await Promise.all([
				api.work.getRecord({ path: { id } }).then((r) => ({ record: r, error: null as string | null }), (e: unknown) =>
					(e as { code?: string } | null)?.code === "not_found" ? { record: null, error: null } : { record: null, error: e instanceof Error ? e.message : "The Record could not be read." }),
				listAll(api, { partOf: id, archived: "1" }).catch(() => ({ items: [] as WorkRow[], truncated: false })),
				dependsOn.length > 0 ? api.work.list({ query: { ids: dependsOn.join(","), fields: "summary", archived: "1" } }).then((p) => p.items).catch(() => [] as WorkRow[]) : Promise.resolve([] as WorkRow[]),
			]);
			return { item: got.item, body: got.body ?? null, etag: got.etag ?? null, record: record.record, recordError: record.error, children: kids.items, childrenTruncated: kids.truncated, deps };
		},
	}),
	/** Every row of a workspace, for the "Move to" choices. */
	moves: (api: Api, workspace: string): QueryDef<WorkList> => ({ queryKey: keys.moves(workspace), queryFn: ({ signal }) => listAll(api, { workspace }, signal) }),
	/** The pending approval requests (archive, graduate, reassign, conflict). */
	requests: (api: Api): QueryDef<ApprovalRow[]> => ({
		queryKey: keys.requests(),
		queryFn: async () => (await api.work.listRequests()).requests.filter((r) => r.status === "pending"),
	}),
	/** Where an item's graduation stands. Not kept on the device: a stored preview would look current offline. */
	graduation: (api: Api, id: string): QueryDef<GraduationView> => ({ queryKey: keys.graduation(id), queryFn: () => api.work.graduationStatus({ path: { id } }) }),
	wolves: (api: Api): QueryDef<string[]> => ({
		queryKey: keys.wolves(),
		queryFn: async () => (await api.wolves.list()).items.filter((w) => w.status !== "retired").map((w) => w.name),
	}),
};

/** A write that lost to a newer one, or that the hub refused as a conflict: the screen is out of date. */
const STALE = new Set(["precondition_failed", "conflict"]);
const staleKeys = (id: string) => (_v: unknown, e: { code: string }): readonly QueryKey[] => (STALE.has(e.code) ? [keys.item(id)] : []);

export interface UpdateVars { id: string; /** The etag the page loaded; the hub answers 412 when it moved on. */ etag: string; body: Parameters<Api["work"]["update"]>[0]["body"] }

export const mutations = {
	update: (api: Api): MutationDef<UpdateVars, unknown> => ({
		mutationFn: (v) => api.work.update({ path: { id: v.id }, body: v.body }, { ifMatch: v.etag }),
		invalidate: () => [keys.all],
		invalidateOnError: (v, e) => staleKeys(v.id)(v, e),
	}),
	/** Start (hold) an item. */
	hold: (api: Api): MutationDef<{ id: string; etag: string }, unknown> => ({
		mutationFn: (v) => api.work.hold({ path: { id: v.id } }, { ifMatch: v.etag }),
		invalidate: () => [keys.all],
		invalidateOnError: (v, e) => staleKeys(v.id)(v, e),
	}),
	unhold: (api: Api): MutationDef<{ id: string; etag: string }, unknown> => ({
		mutationFn: (v) => api.work.unhold({ path: { id: v.id } }, { ifMatch: v.etag }),
		invalidate: () => [keys.all],
		invalidateOnError: (v, e) => staleKeys(v.id)(v, e),
	}),
	/** Approve or reject a pending request. A 409 reads "Already settled" only when the request is no longer pending; any other conflict keeps the hub's text. */
	decide: (api: Api): MutationDef<{ rid: string; decision: "approve" | "reject" }, unknown> => ({
		mutationFn: (v) => settle(api, v.rid, () => (v.decision === "approve" ? api.work.approveRequest({ path: { rid: v.rid } }) : api.work.rejectRequest({ path: { rid: v.rid }, body: {} }))),
		invalidate: () => [keys.all],
		invalidateOnError: () => [keys.requests()],
	}),
	previewGraduation: (api: Api): MutationDef<{ id: string }, unknown> => ({
		mutationFn: (v) => api.work.previewGraduation({ path: { id: v.id }, body: {} }),
		invalidate: (v) => [keys.graduation(v.id)],
	}),
	confirmGraduation: (api: Api): MutationDef<{ id: string; token: string }, unknown> => ({
		mutationFn: (v) => api.work.confirmGraduation({ path: { id: v.id }, body: { token: v.token } }),
		invalidate: () => [keys.all],
	}),
};

async function settle(api: Api, rid: string, fn: () => Promise<unknown>): Promise<unknown> {
	try {
		return await fn();
	} catch (e) {
		if ((e as { code?: string } | null)?.code === "conflict") {
			const still = await api.work.listRequests().then((l) => l.requests.some((r) => r.id === rid && r.status === "pending"), () => true);
			if (!still) throw new Error("Already settled by someone else.");
		}
		throw e;
	}
}

/**
 * Hub topic to what changes. Any `work.*` or `request.*` event refreshes what Work has on screen; a resync does the same.
 * TODO(PR1 work-wolfpack-SjKS2J2): server-side event filtering. With it the console asks only for the ids it shows, and this rule can name `keys.item(ev.id)` instead of everything.
 */
export const events: ServiceEvents = {
	"work.items": { keys: () => [keys.all] },
};
export const workEvents = events;

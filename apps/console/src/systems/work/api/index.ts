"use client";
// Work's calls, all through the SDK client (`runtime.client.api`, /v1 only). Reads refetch on the `work.items` topic (`work.*` and `request.*`
// events) and on a resync, so a stage change, a graduation or a delete made elsewhere shows without a reload.
import { useEffect, useRef } from "react";
import { useRuntime } from "../../../shared/app/app";
import { useLoad, type Load } from "../../../shared/app/use-load";
import { itemFields } from "../model";
import type { Api, ApprovalRow, GraduationView, WorkItemView, WorkRecordView, WorkRow } from "../../../shared/sdk";

const TOPIC = "work.items";
const PAGE = 200;
/** A list follows the hub's cursor page by page; this many pages is the cap (4000 items). */
const MAX_PAGES = 20;

export function useWorkApi(): Api {
	return useRuntime().client.api;
}

export interface WorkspaceOption { id: string; label: string }

export function useWorkspaces(): { load: Load<WorkspaceOption[]>; reload: () => Promise<void> } {
	const api = useWorkApi();
	return useLoad("work.workspaces", async () => {
		const page = await api.workspaces.list();
		return page.items.map((w) => ({ id: w.id, label: w.label ?? w.name }));
	});
}

export interface WorkList { items: WorkRow[]; /** The cap stopped the paging: there are more items than shown. */ truncated: boolean }

type ListQuery = NonNullable<Parameters<Api["work"]["list"]>[0]>["query"];

/** Every row of a query (summary rows), following the cursor. `stop()` true ends the loop early (the view moved on). */
async function listAll(api: Api, query: NonNullable<ListQuery>, stop: () => boolean = () => false): Promise<WorkList> {
	const items: WorkRow[] = [];
	let cursor: string | undefined;
	for (let n = 0; n < MAX_PAGES; n++) {
		if (stop()) return { items, truncated: false };
		const page = await api.work.list({ query: { ...query, fields: "summary", limit: PAGE, ...(cursor ? { cursor } : {}) } });
		items.push(...page.items);
		if (!page.next) return { items, truncated: false };
		cursor = page.next;
	}
	return { items, truncated: true };
}

/**
 * Every item of a workspace (summary rows), following the pages. `retired` also loads graduated and archived ones.
 * The stage and assignee filters stay in the browser on purpose: the tree keeps a parent whose child matches, and a server filter would drop it.
 */
export function useWorkList(workspace: string | null, retired: boolean): { load: Load<WorkList>; reload: () => Promise<void> } {
	const api = useWorkApi();
	// The page loop stops when the view unmounts or the workspace changes (a newer run or the cleanup moves `run`).
	const run = useRef(0);
	useEffect(() => () => { run.current++; }, [workspace, retired]);
	return useLoad(workspace === null ? null : `work.list.${workspace}.${retired ? "all" : "live"}`, () => {
		const mine = ++run.current;
		return listAll(api, { workspace: workspace ?? "", archived: retired ? "1" : "0" }, () => run.current !== mine);
	}, { topic: TOPIC, debounceMs: 800 });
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
	/** Titles of the items this one depends on (id to row), as far as the hub answered. */
	deps: WorkRow[];
}

export function useWorkDetail(id: string | null): { load: Load<WorkDetail>; reload: () => Promise<void> } {
	const api = useWorkApi();
	// Not saved on the device: the working document and the Record can be long and private to this hub.
	return useLoad(id === null ? null : `work.item.${id}`, async () => {
		const got = await api.work.get({ path: { id: id ?? "" } });
		const { dependsOn } = itemFields(got.item);
		const [record, kids, deps] = await Promise.all([
			api.work.getRecord({ path: { id: id ?? "" } }).then((r) => ({ record: r, error: null as string | null }), (e: unknown) =>
				(e as { code?: string } | null)?.code === "not_found" ? { record: null, error: null } : { record: null, error: e instanceof Error ? e.message : "The Record could not be read." }),
			listAll(api, { partOf: id ?? "", archived: "1" }).catch(() => ({ items: [] as WorkRow[], truncated: false })),
			dependsOn.length > 0 ? api.work.list({ query: { ids: dependsOn.join(","), fields: "summary", archived: "1" } }).then((p) => p.items).catch(() => [] as WorkRow[]) : Promise.resolve([] as WorkRow[]),
		]);
		return { item: got.item, body: got.body ?? null, etag: got.etag ?? null, record: record.record, recordError: record.error, children: kids.items, childrenTruncated: kids.truncated, deps };
	}, { topic: TOPIC, snapshot: false });
}

/** Every row of a workspace, for the "Move to" choices (paged; `truncated` when the cap hit). Not saved on the device. */
export function useMoveTargets(workspace: string, enabled: boolean): { load: Load<WorkList>; reload: () => Promise<void> } {
	const api = useWorkApi();
	return useLoad(enabled ? `work.moves.${workspace}` : null, () => listAll(api, { workspace }), { snapshot: false });
}

/** The pending approval requests (archive, graduate, reassign, conflict). */
export function useApprovals(): { load: Load<ApprovalRow[]>; reload: () => Promise<void> } {
	const api = useWorkApi();
	return useLoad("work.requests", async () => (await api.work.listRequests()).requests.filter((r) => r.status === "pending"), { topic: TOPIC });
}

/** Where an item's graduation stands. Not saved on the device: a stored preview would look current offline. */
export function useGraduation(id: string | null): { load: Load<GraduationView>; reload: () => Promise<void> } {
	const api = useWorkApi();
	return useLoad(id === null ? null : `work.graduation.${id}`, () => api.work.graduationStatus({ path: { id: id ?? "" } }), { topic: TOPIC, snapshot: false });
}

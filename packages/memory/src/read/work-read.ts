/**
 * The hub's work items for the memory readers and the console Work view (`GET /v1/work`, `GET /v1/work/:id`), shaped by
 * `work-log/work-shape.ts`. Unconfigured (no endpoint or token) reads as `unconfigured`; nothing here writes.
 */
import { isV1Error } from "@wolfpack/client";
import { workHub } from "@wolfpack/client/glue";
import type { BoundWork, WorkChild, WorkListItem, WorkRecordResponse } from "@wolfpack/protocol";
import { sharedRead } from "./work-share.js";
import { readFocusOfConversation } from "../den/focus-file.js";
import { shapeWorkList, shapeWorkRecord, toWorkChild, type ShapeWorkItem } from "../work-log/work-shape.js";

/** Work item ids (`work-<domain>-<hash>`). */
const WORK_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
export const isWorkId = (id: string): boolean => WORK_ID.test(id);

/** A work item as the KB graph builder takes it (structurally `WorkSource` of kb-read; memory names kb-read only in the port builder). */
export interface WorkSource {
  id: string;
  domain?: string;
  title?: string;
  kind?: string;
  stage?: string;
  archived?: boolean;
  graduated?: boolean | string | null;
  container?: boolean;
  partOf?: string | null;
  dependsOn?: string[];
  assignee?: string;
  updated?: string;
}

/** The Work API item as far as the page data needs it (fields the server may omit are optional). */
export type ApiWorkItem = ShapeWorkItem;

type WorkFetch =
  | { kind: "ok"; item: ApiWorkItem; body: string }
  | { kind: "not_found" }
  | { kind: "unconfigured" }
  | { kind: "error"; message: string; timedOut?: boolean };

const WORK_TIMEOUT_MS = 3000;

/** `work.get` on the hub (`GET /v1/work/:id`): the item and its plan body. */
export function fetchWorkItem(id: string, work: { endpoint?: string; token?: string }): Promise<WorkFetch> {
  return sharedRead(work, id, () => readItem(id, work));
}

async function readItem(id: string, work: { endpoint?: string; token?: string }): Promise<WorkFetch> {
  const hub = workHub(work, WORK_TIMEOUT_MS);
  if (!hub) return { kind: "unconfigured" };
  try {
    const data = (await hub.work.get({ path: { id } })) as { item?: ApiWorkItem; body?: string | null };
    if (!data.item) return { kind: "error", message: `GET ${id}: no item in response` };
    return { kind: "ok", item: data.item, body: data.body ?? "" };
  } catch (e) {
    if (isV1Error(e, "not_found")) return { kind: "not_found" };
    if (isV1Error(e, "timeout")) return { kind: "error", message: `GET ${id}: timed out`, timedOut: true };
    if (isV1Error(e) && e.status !== undefined) return { kind: "error", message: `GET ${id}: HTTP ${e.status}` };
    return { kind: "error", message: (e instanceof Error ? e.message : String(e)).split("\n")[0].slice(0, 200) };
  }
}

/**
 * GET <endpoint>/work?domain=<d>, one request per domain in parallel, concatenated (archived included; the graph builder
 * filters). Never the whole list: that is ~1.6 MB / ~4 s, over the 3 s limit, and grows with every item. Scoped reads stay small.
 * Undefined when the API is unconfigured or unreachable, so the caller falls back to the KB work files.
 */
export async function fetchWorkSources(endpoint: string | undefined, token: string | undefined, domains: string[]): Promise<WorkSource[] | undefined> {
  const hub = workHub({ endpoint, token }, WORK_TIMEOUT_MS);
  if (!hub) return undefined;
  try {
    const pages = await Promise.all(
      domains.map(async (d) => {
        const data = (await hub.work.list({ query: { workspace: d, fields: "summary", archived: "1" } })) as {
          items?: Array<ApiWorkItem & { assignee?: string }>;
        };
        if (!Array.isArray(data.items)) throw new Error("no items");
        return data.items;
      }),
    );
    return pages
      .flat()
      .filter((w) => typeof w.id === "string" && typeof w.domain === "string")
      .map((w) => ({
        id: w.id,
        domain: w.domain,
        ...(w.title ? { title: w.title } : {}),
        ...(w.kind ? { kind: w.kind } : {}),
        ...(w.stage ? { stage: w.stage } : {}),
        ...(w.archived ? { archived: true } : {}),
        ...(w.graduated ? { graduated: w.graduated } : {}),
        ...(w.container ? { container: true } : {}),
        ...(w.partOf ? { partOf: w.partOf } : {}),
        ...(Array.isArray(w.dependsOn) ? { dependsOn: w.dependsOn } : {}),
        ...(w.assignee ? { assignee: w.assignee } : {}),
        ...(w.updated ? { updated: w.updated } : {}),
      }));
  } catch {
    return undefined;
  }
}

/** Re-exported: the shaping constants live in @wolfpack/memory (shared with hubd). */

/** `work.list` with `partOf`: the items directly under a feature (archived included). Undefined on any failure (children are best effort). */
async function fetchChildren(id: string, work: { endpoint?: string; token?: string }): Promise<WorkChild[] | undefined> {
  const hub = workHub(work, WORK_TIMEOUT_MS);
  if (!hub) return undefined;
  try {
    const data = (await hub.work.list({ query: { partOf: id, archived: "1" } })) as { items?: ApiWorkItem[] };
    if (!Array.isArray(data.items)) return undefined;
    return data.items.filter((c) => typeof c.id === "string").map(toWorkChild);
  } catch {
    return undefined;
  }
}

export type WorkRecordResult =
  | { kind: "ok"; value: WorkRecordResponse }
  | { kind: "not_found" }
  | { kind: "unconfigured" }
  | { kind: "error"; message: string };

export type WorkListResult = { kind: "ok"; items: WorkListItem[] } | { kind: "unconfigured" } | { kind: "error"; message: string };

/**
 * GET <endpoint>/work?domain=: the domain's items for the console's Work view. Graduated and archived items are left out
 * unless `includeGraduated`. Unlike the best-effort readers this reports failures, so the view can say why it is empty.
 */
export async function readWorkList(domain: string, includeGraduated: boolean, work: { endpoint?: string; token?: string }): Promise<WorkListResult> {
  const hub = workHub(work, WORK_TIMEOUT_MS);
  if (!hub) return { kind: "unconfigured" };
  try {
    const data = (await hub.work.list({ query: { workspace: domain, fields: "summary", archived: includeGraduated ? "1" : "0" } })) as {
      items?: ApiWorkItem[];
    };
    if (!Array.isArray(data.items)) return { kind: "error", message: "unexpected response" };
    const items: WorkListItem[] = shapeWorkList(data.items, domain, includeGraduated);
    return { kind: "ok", items };
  } catch (e) {
    return { kind: "error", message: e instanceof Error ? e.message : String(e) };
  }
}

/** The item's page data (plan, Record, links) through the Work API client. */
export async function readWorkRecord(id: string, work: { endpoint?: string; token?: string }): Promise<WorkRecordResult> {
  const r = await fetchWorkItem(id, work);
  if (r.kind !== "ok") return r;
  const { item, body } = r;
  const listed = item.kind === "feature" ? await fetchChildren(item.id, work) : undefined;
  return { kind: "ok", value: shapeWorkRecord(item, body, listed) };
}

/**
 * The work item the thread of a conversation lineage root focuses (`<den>/wolfd/focus/<thread id>.json`, read fresh, never cached). Title and kind are best effort via the Work API.
 */
export async function readBound(den: string, conversationId: string, work: { endpoint?: string; token?: string }): Promise<BoundWork | null> {
  if (!/^\d+$/.test(conversationId)) return null;
  const workId = readFocusOfConversation(den, Number(conversationId))?.itemId;
  if (!workId) return null;
  const r = await fetchWorkItem(workId, work);
  return r.kind === "ok" ? { workId, ...(r.item.title ? { title: r.item.title } : {}), ...(r.item.kind ? { kind: r.item.kind } : {}) } : { workId };
}

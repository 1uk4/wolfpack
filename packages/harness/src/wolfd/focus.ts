/**
 * Focus a thread (PUT /v1/threads/:id/focus): the console's counterpart of the agent's `task_bind`. It writes the
 * thread's focus record (`<den>/wolfd/focus/<thread id>.json`; the memory extension reads it fresh on its next prompt,
 * so the agent learns of the change from the active-task section), with the same fields the extension writes:
 * workspace (the item's domain), itemId, and the real feature as `featureId` when the item has one.
 *
 * Focus excludes nobody (ADR 0036): two threads may focus one item. The cross-thread check is the hub's
 * `PUT /v1/work/:id/hold`, taken when a thread starts a unit (`task_claim`), not here.
 * Pure of HTTP: it throws HttpError, the server maps it.
 */
import { HttpError } from "./http-error.js";
import { memory } from "./adapters/memory.js";
import { type Focus } from "@wolfpack/memory";
import { kb } from "./adapters/kb.js";
const { roleOfWorkKind } = kb();
const { readFocus, writeFocus } = memory();

/** Items a thread can focus directly (a feature is a workspace: only a feature thread may focus its own). */
const FOCUSABLE = ["task", "issue", "spike"];

export interface FocusInput {
  den: string;
  work: { endpoint?: string; token?: string };
  threadId: string;
  /** The feature a feature thread was opened for; its tasks are the only items it accepts. */
  threadFeature?: string;
  workspace?: string;
  itemId?: string;
}

export async function focusThread(i: FocusInput): Promise<{ focus: Focus; previous?: string }> {
  const previous = readFocus(i.den, i.threadId)?.itemId;
  const since = new Date().toISOString();
  if (i.itemId === undefined) {
    if (!i.workspace) throw new HttpError("invalid_request", "workspace or itemId is required");
    if (i.threadFeature) throw new HttpError("invalid_request", "a feature thread keeps its feature's workspace");
    const focus: Focus = { workspace: i.workspace, since };
    writeFocus(i.den, i.threadId, focus);
    return { focus, ...(previous ? { previous } : {}) };
  }
  if (!memory().isWorkId(i.itemId)) throw new HttpError("invalid_request", "malformed work item id");
  const r = await memory().fetchWorkItem(i.itemId, i.work);
  if (r.kind === "unconfigured") throw new HttpError("memory_unavailable", "this wolf has no Work API configured");
  if (r.kind === "not_found") throw new HttpError("not_found", `work item ${i.itemId}`);
  if (r.kind === "error") throw new HttpError("engine_error", r.message);
  const item = r.item;
  const own = i.threadFeature === i.itemId;
  if (!own && !FOCUSABLE.includes(item.kind ?? "")) throw new HttpError("invalid_request", `${i.itemId} is ${item.kind ? `a ${item.kind}, a workspace` : "not focusable"}: focus one of its tasks`);
  if (item.archived || item.graduated) throw new HttpError("invalid_request", `${i.itemId} is archived or graduated and cannot be focused`);
  if (i.threadFeature && !own && item.partOf !== i.threadFeature) throw new HttpError("invalid_request", `${i.itemId} is not a task of this thread's feature (${i.threadFeature})`);
  const workspace = item.domain ?? "";
  if (i.workspace && i.workspace !== workspace) throw new HttpError("invalid_request", `${i.itemId} is in workspace ${workspace}, not ${i.workspace}`);

  // The Record lives on the parent when that is a real feature (not the Inbox container).
  let featureId: string | undefined = own ? i.itemId : undefined;
  if (!own && item.partOf) {
    const parent = await memory().fetchWorkItem(item.partOf, i.work);
    if (parent.kind === "ok" && roleOfWorkKind(String(parent.item.kind)) === "deliverable" && !parent.item.container) featureId = parent.item.id;
  }
  const focus: Focus = { workspace, itemId: i.itemId, since, ...(featureId ? { featureId } : {}) };
  writeFocus(i.den, i.threadId, focus);
  return { focus, ...(previous && previous !== i.itemId ? { previous } : {}) };
}

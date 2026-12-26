/**
 * The worker-token write gate for `/v1/work` (server.ts): the role on the workspace, and the assignee for anything but a note or a Record append
 * (work-wolfpack-AuW1yc4, decision 0065). A wolf's write needs: the `write-items` role on the item's workspace, then, for anything but a
 * note or a Record write, to be the item's assignee. An unassigned item is the owner's. Owner and console tokens are never asked.
 * Callers run it inside the write queue AFTER the idempotency replay check, so a refusal is never stored under a key.
 */
import { roleCan, type WolfRole, type WorkspacePermission } from "@wolfpack/protocol";
import { HubError } from "../../server/errors.js";
import { RECORD_CLOSED, type WorkOp } from "./work-writes.js";

const NO_ASSIGNEE = "this item has no assignee; only the owner can change it";

/** A Record write: the `## Record` section (the name `normalisePatch` maps only the literal "Record" to) or a recordAppend line set. */
const isRecordWriteOp = (o: WorkOp): boolean => (o.op === "section" && o.name === "record") || o.op === "recordAppend";

/** True when the request is only notes and Record writes: open to any item the wolf may write. */
const isAppendOnly = (ops: readonly WorkOp[]): boolean => ops.every((o) => o.op === "note" || isRecordWriteOp(o));

/** The assignee rule: only the assignee changes an item (appends excepted). Throws `forbidden`. */
export function gateAssignee(item: { assignee?: unknown; archived?: unknown }, wolf: string, ops: readonly WorkOp[]): void {
  if (!isAppendOnly(ops)) {
    if (!item.assignee) throw new HubError("forbidden", NO_ASSIGNEE);
    if (String(item.assignee) !== wolf)
      throw new HubError("forbidden", `assigned to ${String(item.assignee)}; only ${String(item.assignee)} or the owner can change it`);
  }
  // The Record of an archived item is closed to workers, held or not.
  if (item.archived && ops.some(isRecordWriteOp)) throw new HubError("conflict", "item is archived; its Record is closed", { code: RECORD_CLOSED });
}

/** The role rule: the wolf's role on the workspace must allow `permission`. Throws `forbidden`. */
export function gateRole(roles: Record<string, WolfRole> | undefined, wolf: string, workspace: unknown, permission: WorkspacePermission): void {
  const ws = String(workspace);
  const role = roles && Object.hasOwn(roles, ws) ? roles[ws] : undefined;
  if (role === undefined || !roleCan(role, permission))
    throw new HubError(
      "forbidden",
      `wolf ${JSON.stringify(wolf.slice(0, 40))} has ${role ? `the ${role} role` : "no role"} on workspace ${JSON.stringify(ws.slice(0, 60))}, which does not allow ${permission}`,
    );
}

import type { WorkOp } from "./work-writes.js";

/** Ops only an operator may issue: whole-body replace and direct assignee writes. A non-operator gets 403 `forbidden`. */
function isOwnerOnlyOp(op: WorkOp): boolean {
  return op.op === "body" || op.op === "assign" || op.op === "loop" || (op.op === "section" && op.name === "prompt");
}
export const LOOP_OWNER_ONLY_MESSAGE = "loop settings can only be changed by the owner from the console";
const MIXED_OWNER_ONLY_MESSAGE = "loop settings, the body and the assignee can only be changed by the owner from the console";

/** The owner-only gate for one item's ops: null when any actor may write them; else the 403 message. On a loop item a schedule edit is owner-only too. */
export function ownerOnlyGate(ops: WorkOp[], itemHasLoop: boolean): { message?: string } | null {
  const loopish = ops.some((o) => o.op === "loop" || (o.op === "section" && o.name === "prompt")) || (itemHasLoop && ops.some((o) => o.op === "schedule"));
  if (!loopish && !ops.some(isOwnerOnlyOp)) return null;
  if (!loopish) return {};
  return { message: ops.some((o) => o.op === "body" || o.op === "assign") ? MIXED_OWNER_ONLY_MESSAGE : LOOP_OWNER_ONLY_MESSAGE };
}

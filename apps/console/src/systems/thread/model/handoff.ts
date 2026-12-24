/**
 * Handoff result: the home thread's `thread_open` tool result, parsed. PURE.
 * Success text: `Handed off <work id>: thread <tid>, branch <b>, created|reused, pointer …`.
 * The thread id is only in that text. Anything else (refusal, "Not handed off", error) is not a handoff.
 */
import type { PendingCard } from "@wolfpack/protocol";
import type { QueuedRow } from "./session.ts";
import type { ToolEntry } from "./tool-rows.ts";

export interface HandoffResult {
  workId: string;
  threadId: string;
  /** Absent when the result says `(none)`. */
  branch?: string;
  created: boolean;
  /** False when the result says `pointer not accepted`: the thread exists but the brief was not delivered. */
  pointerAccepted: boolean;
}

const HANDED_OFF = /^Handed off (work-[\w-]+): thread (\S+?), branch (.+?), (created|reused), pointer (accepted|not accepted)/;

export function parseHandoffResult(entry: Pick<ToolEntry, "name" | "status" | "result">): HandoffResult | null {
  if (entry.name !== "thread_open" || entry.status !== "done" || !entry.result) return null;
  const m = HANDED_OFF.exec(entry.result.trimStart());
  if (!m) return null;
  const branch = m[3]!;
  return { workId: m[1]!, threadId: m[2]!, ...(branch === "(none)" ? {} : { branch }), created: m[4] === "created", pointerAccepted: m[5] === "accepted" };
}

/** Composer rows: Hand-off confirmations (the card wolfd's `thread_open` tool raises) live in the composer's queued list, not in the ask dock: one row per
 * card, "Hand off" to confirm, ✕ to decline. They stay until clicked; a message, a steer or a turn ending does not close them.
 */
export const isHandoff = (p: { card: { tool: string } }): boolean => p.card.tool === "thread_open";

/** The work item ("work-x-abc Title") out of the card's question "Hand off <id> <title> to its thread?"; the whole question when it has another shape. */
const itemOf = (p: PendingCard): string => {
  const q = p.card.fields[0]?.label ?? "";
  return q.replace(/^Hand off\s+/, "").replace(/\s+to its thread\?$/, "") || "Hand off";
};

/** Queue rows for the hand-off cards among `pending`, oldest first. */
export const handoffRows = (pending: readonly PendingCard[]): QueuedRow[] =>
  pending.filter(isHandoff).map((p) => ({ id: `handoff-${p.callId}`, kind: "handoff", text: itemOf(p), callId: p.callId }));

/** Splits hand-offs out of a cards bundle: the rest (what the ask dock and the badges count) and the hand-off cards. */
export function withoutHandoffs<T extends { pending: PendingCard[] }>(cards: T): { cards: T; handoffs: PendingCard[] } {
  const handoffs = cards.pending.filter(isHandoff);
  return handoffs.length === 0 ? { cards, handoffs } : { cards: { ...cards, pending: cards.pending.filter((p) => !isHandoff(p)) }, handoffs };
}

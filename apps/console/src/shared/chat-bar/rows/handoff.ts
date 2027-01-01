/**
 * Hand-off rows: the card wolfd's `thread_open` raises on the home thread. It lives in the chat bar's queued list, never in the ask dock,
 * and is answered with the thread's own card answer. Two shapes: the paged confirm card (the item in its question) and the row card
 * (`meta.row: "handoff"`). Matched by tool, so both count. PURE.
 */
import type { PendingCard } from "@wolfpack/protocol";

export const isHandoffCard = (p: { card: { tool: string } }): boolean => p.card.tool === "thread_open";

export interface HandoffCard {
  callId: string;
  label: string;
  body: string;
}

export const handoffOf = (p: PendingCard): HandoffCard => {
  const meta = p.card.meta ?? {};
  const str = (k: string): string => (typeof meta[k] === "string" ? (meta[k] as string) : "");
  const field = p.card.fields[0];
  // "Hand off <id> <title> to its thread?"; the whole question when it has another shape.
  const asked = (field?.label ?? "").replace(/^Hand off\s+/, "").replace(/\s+to its thread\?$/, "");
  return { callId: p.callId, label: `Hand off: ${str("title") || str("workId") || asked}`, body: str("text") || (field?.description ?? "") };
};

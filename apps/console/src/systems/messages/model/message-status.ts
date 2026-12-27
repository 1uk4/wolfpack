import type { WolfMessage } from "@wolfpack/protocol";

/** The filter's names for the hub's statuses (`sent` covers both sides of delivery). */
export const STATUS_LABELS: Record<WolfMessage["status"], string> = {
  pending: "Waiting for you",
  promoted: "Waiting in Needs you",
  sent: "Approved",
  declined: "Declined",
};

/** How long after the decision delivery is still tried: MAX_AGE_MS in hubd's services/messages/delivery.ts, which the console cannot import. */
const DELIVERY_GIVES_UP_MS = 30 * 86_400_000;

/** A message's state in the owner's words. `deliveredAt` means the recipient's wolfd took it, not that it was read. */
export function statusText(m: Pick<WolfMessage, "status" | "deliveredAt" | "decidedAt">, now = Date.now()): string {
  if (m.status === "pending") return "Waiting for you";
  if (m.status === "promoted") return "Waiting in Needs you";
  if (m.status === "declined") return "Declined";
  if (m.deliveredAt) return "Delivered";
  return m.decidedAt && now - Date.parse(m.decidedAt) > DELIVERY_GIVES_UP_MS ? "Approved, not delivered" : "Approved, not delivered yet";
}

/**
 * Wolf-to-wolf message rows (work-wolfpack-4M8l0cf): the card wolfd raises on the sender's home thread for a message waiting on the owner. It is
 * decided on the hub with the owner's sign-in; wolfd refuses its answer and skip routes, so it is never drawn as a card. PURE.
 */
import type { PendingCard } from "@wolfpack/protocol";

export const isWolfMessage = (p: Pick<PendingCard, "card">): boolean => p.card.meta?.["row"] === "message";

export interface WolfMessageCard {
  id: string;
  from: string;
  to: string;
  text: string;
}

export const wolfMessageOf = (p: Pick<PendingCard, "card">): WolfMessageCard => {
  const meta = p.card.meta ?? {};
  const str = (k: string): string => (typeof meta[k] === "string" ? (meta[k] as string) : "");
  return { id: str("messageId"), from: str("from"), to: str("to"), text: str("text") };
};

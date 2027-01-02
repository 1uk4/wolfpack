"use client";

/** A hand-off card's row, drawn by the chat bar and, when the bar is not showing that thread's rows, by the thread page's card dock. */
import { useSyncExternalStore } from "react";
import type { PendingCard } from "@wolfpack/protocol";
import type { ThreadSession } from "../../../systems/thread/model/session";
import { useHandoffPress } from "../../needs-you/handoff-press";
import { demoHandoffAnswer, isDemoHandoff } from "./handoff-demo";
import { OwnerActionRow } from "./owner-action-row";

export type HandoffSession = Pick<ThreadSession, "answerHandoff" | "reload">;

/** Threads whose hand-off rows the chat bar has on screen, counted. */
let shown: ReadonlyMap<string, number> = new Map();
const subs = new Set<() => void>();
const subscribe = (cb: () => void) => {
  subs.add(cb);
  return () => void subs.delete(cb);
};
const count = (thread: string, by: number): void => {
  shown = new Map(shown).set(thread, (shown.get(thread) ?? 0) + by);
  for (const cb of subs) cb();
};
/** The chat bar says it has `thread`'s rows on screen until the returned function runs. */
export function showHandoffRows(thread: string): () => void {
  count(thread, 1);
  return () => count(thread, -1);
}
export function useHandoffRowsShown(thread: string): boolean {
  const read = () => (shown.get(thread) ?? 0) > 0;
  return useSyncExternalStore(subscribe, read, read);
}

export function HandoffRow({ card, session }: { card: PendingCard; session: HandoffSession }) {
  const { callId } = card;
  const row = useHandoffPress(
    card,
    (yes) => (isDemoHandoff(callId) ? demoHandoffAnswer(callId) : session.answerHandoff(callId, yes)),
    () => session.reload(),
  );
  return (
    <OwnerActionRow
      heading={row.label}
      body={row.body}
      labels={{ send: "Hand off", toggle: `hand-off of ${row.name}`, confirm: `Hand off ${row.name}`, decline: `Decline hand-off of ${row.name}` }}
      busy={row.busy}
      status={row.status}
      error={row.error}
      onSend={() => void row.answer(true)}
      onDecline={() => void row.answer(false)}
    />
  );
}

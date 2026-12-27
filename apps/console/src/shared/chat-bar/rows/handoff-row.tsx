"use client";

/**
 * A hand-off card's row, drawn by the chat bar and, when the bar is not showing that thread's rows, by the thread page's card dock. The card
 * says where the hand-off stands (`meta.state`, `meta.error`, a held answer) and the row is there for as long as the card is pending; only
 * what the card cannot know yet (a press on its way, a failed press) is kept here, outside the component, because the lists remount.
 */
import { useEffect, useSyncExternalStore } from "react";
import type { PendingCard } from "@wolfpack/protocol";
import type { ThreadSession } from "../../../systems/thread/model/session";
import { handoffOf } from "./handoff";
import { demoHandoffAnswer, isDemoHandoff } from "./handoff-demo";
import { OwnerActionRow } from "./owner-action-row";

export type HandoffSession = Pick<ThreadSession, "answerHandoff" | "reload">;

/** How long an accepted press may leave the card as it was before the thread is read again. */
const UNCHANGED_MS = 30_000;

/** A press, and what the card said when it was made: a card that says something else since then overrules it. */
interface Press {
  said: string;
  busy?: "send" | "decline";
  error?: string;
  note?: string;
  /** The wolf took the answer; the card has yet to say what came of it. */
  sent?: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

let presses: ReadonlyMap<string, Press> = new Map();
/** Threads whose hand-off rows the chat bar has on screen, counted. */
let shown: ReadonlyMap<string, number> = new Map();
const subs = new Set<() => void>();
const emit = (): void => {
  for (const cb of subs) cb();
};
const subscribe = (cb: () => void) => {
  subs.add(cb);
  return () => void subs.delete(cb);
};
const set = (id: string, p: Press | undefined): void => {
  clearTimeout(presses.get(id)?.timer);
  const next = new Map(presses);
  if (p) next.set(id, p);
  else next.delete(id);
  presses = next;
  emit();
};

/** An accepted press: busy until the card says something new. If it never does, the row is freed; the wolf refuses a second yes. */
function accepted(id: string, said: string, busy: "send" | "decline", session: HandoffSession): void {
  const timer = setTimeout(() => {
    void session.reload().then(() => {
      if (presses.get(id) === press) set(id, { said, note: "Nothing has changed yet. You can press again." });
    });
  }, UNCHANGED_MS);
  const press: Press = { said, busy, sent: true, timer };
  set(id, press);
}

const count = (thread: string, by: number): void => {
  shown = new Map(shown).set(thread, (shown.get(thread) ?? 0) + by);
  emit();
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
  const all = useSyncExternalStore(
    subscribe,
    () => presses,
    () => presses,
  );
  const { callId, label, body } = handoffOf(card);
  const name = label.replace(/^Hand off: /, "");
  const meta = card.card.meta ?? {};
  const opening = meta["state"] === "opening";
  const failed = typeof meta["error"] === "string" ? meta["error"] : undefined;
  const said = JSON.stringify([opening, failed]);
  const held = card.heldAnswer !== undefined;
  const kept = all.get(callId);
  // A press is over once the card has said something else, or holds the answer it sent. Deleted, so it cannot come back.
  const over = kept !== undefined && (kept.said !== said || (held && kept.sent === true));
  const press = over ? undefined : kept;
  useEffect(() => {
    if (over) set(callId, undefined);
  }, [over, callId]);
  const answer = async (yes: boolean) => {
    const busy = yes ? "send" : "decline";
    set(callId, { said, busy });
    try {
      await (isDemoHandoff(callId) ? demoHandoffAnswer(callId) : session.answerHandoff(callId, yes));
      // A row card is accepted at once and stays listed while the wolf works: busy until it says something new. After an error the
      // session has just read the card again, so what it says stands, as it does for a paged card (dropped or held by now).
      if (meta["row"] !== "handoff" || failed !== undefined) set(callId, undefined);
      else accepted(callId, said, busy, session);
    } catch {
      // Never the server's words: they name its routes (work-wolfpack-Kh7qygD).
      set(callId, { said, error: yes ? "Could not hand off. Try again." : "Could not decline. Try again." });
    }
  };
  return (
    <OwnerActionRow
      heading={label}
      body={body}
      labels={{ send: "Hand off", toggle: `hand-off of ${name}`, confirm: `Hand off ${name}`, decline: `Decline hand-off of ${name}` }}
      busy={opening ? "send" : press?.busy}
      status={opening ? "Opening…" : press?.busy ? undefined : held ? "Waiting for your other answers" : press?.note}
      error={press?.busy || press?.note || opening ? undefined : (press?.error ?? failed)}
      onSend={() => void answer(true)}
      onDecline={() => void answer(false)}
    />
  );
}

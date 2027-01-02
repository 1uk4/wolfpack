"use client";
// The chat's and the page's hand-off rows. Only what the card cannot say yet (a press on its way or failed) is kept here: lists remount.
import { useEffect, useSyncExternalStore } from "react";
import type { PendingCard } from "@wolfpack/protocol";
import { handoffOf } from "../chat-bar/rows/handoff";
import { answerRefusal } from "./refusal";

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
function accepted(id: string, said: string, busy: "send" | "decline", reload: () => Promise<unknown>): void {
  const timer = setTimeout(() => {
    void reload().then(() => {
      if (presses.get(id) === press) set(id, { said, note: "Nothing has changed yet. You can press again." });
    });
  }, UNCHANGED_MS);
  const press: Press = { said, busy, sent: true, timer };
  set(id, press);
}

export function useHandoffPress(
  card: Pick<PendingCard, "callId" | "card" | "heldAnswer">,
  send: (yes: boolean) => Promise<unknown>,
  reload: () => Promise<unknown>,
) {
  const all = useSyncExternalStore(
    subscribe,
    () => presses,
    () => presses,
  );
  const { callId, label, body } = handoffOf(card as PendingCard);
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
    if (presses.get(callId)?.busy) return;
    const busy = yes ? "send" : "decline";
    set(callId, { said, busy });
    try {
      await send(yes);
      // A row card is accepted at once and stays listed while the wolf works: busy until it says something new. After an error the
      // session has just read the card again, so what it says stands, as it does for a paged card (dropped or held by now).
      if (meta["row"] !== "handoff" || failed !== undefined) set(callId, undefined);
      else accepted(callId, said, busy, reload);
    } catch (e) {
      const fallback = yes ? "Could not hand off. Try again." : "Could not decline. Try again.";
      set(callId, { said, error: answerRefusal(e, fallback, "Already opening") });
    }
  };
  return {
    label,
    name,
    body,
    busy: opening ? ("send" as const) : press?.busy,
    status: opening ? "Opening…" : press?.busy ? undefined : held ? "Waiting for your other answers" : press?.note,
    error: press?.busy || press?.note || opening ? undefined : (press?.error ?? failed),
    answer,
  };
}

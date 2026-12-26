"use client";

/**
 * The wolf message rows of the chat bar (work-wolfpack-4M8l0cf). Send and ✕ go to the hub with the owner's sign-in, never to wolfd. What a row
 * is doing lives here, not in the component: the queued list remounts (dock, sheet, switcher) and the buttons must still be disabled.
 * A decided row says so for a moment and goes, without waiting for wolfd to close its card.
 */
import { useSyncExternalStore, type ReactNode } from "react";
import type { PendingCard } from "@wolfpack/protocol";
import { isWolfMessage, wolfMessageOf, type WolfMessageCard } from "./wolf-message";
import { useRuntime, useWritesEnabled } from "../../app/app";
import { demoDecision, isDemoMessage, messageDemoCards } from "./message-demo";
import { OwnerActionRow } from "./owner-action-row";

/** How long "Sent" / "Declined" stays before the row goes. */
const SETTLED_MS = 1500;

interface RowState {
  busy?: "send" | "decline";
  outcome?: string;
  error?: string;
  gone?: boolean;
}

let states: ReadonlyMap<string, RowState> = new Map();
const subs = new Set<() => void>();
const set = (id: string, s: RowState): void => {
  states = new Map(states).set(id, s);
  for (const cb of subs) cb();
};
const subscribe = (cb: () => void) => {
  subs.add(cb);
  return () => void subs.delete(cb);
};
const snapshot = () => states;

/** The hub's answer is the message as it now is: an earlier decision elsewhere comes back as that decision, which settles the row too. */
async function decide(id: string, action: "send" | "decline", call: () => Promise<{ message: { status: string } }>): Promise<void> {
  set(id, { busy: action });
  try {
    const { message } = await call();
    const outcome = message.status === "declined" ? "Declined" : "Sent";
    set(id, { outcome });
    setTimeout(() => set(id, { outcome, gone: true }), SETTLED_MS);
  } catch (e) {
    set(id, { error: e instanceof Error ? e.message : `Could not ${action} the message.` });
  }
}

function WolfMessageRow({ message, state }: { message: WolfMessageCard; state: RowState | undefined }) {
  const { client } = useRuntime();
  const writes = useWritesEnabled();
  const { id } = message;
  const send = () => (isDemoMessage(id) ? demoDecision(id, "sent") : client.api.messages.send({ path: { id } }));
  const decline = () => (isDemoMessage(id) ? demoDecision(id, "declined") : client.api.messages.decline({ path: { id }, body: {} }));
  return (
    <OwnerActionRow
      from={message.from}
      to={message.to}
      text={message.text}
      labels={{ send: "Send", of: "message" }}
      busy={state?.busy}
      outcome={state?.outcome}
      error={state?.error}
      disabled={!writes && !isDemoMessage(id)}
      onSend={() => void decide(id, "send", send)}
      onDecline={() => void decide(id, "decline", decline)}
    />
  );
}

/** Splits the message cards out of `bundle`: the other cards, how many rows still wait, and the rows themselves (absent when there are none). */
export function useMessageRows<T extends { pending: PendingCard[] }>(bundle: T): { cards: T; count: number; lead: ReactNode } {
  const now = useSyncExternalStore(subscribe, snapshot, snapshot);
  const demo = messageDemoCards();
  const found = [...bundle.pending.filter(isWolfMessage), ...demo].map(wolfMessageOf).filter((m) => !now.get(m.id)?.gone);
  const cards = { ...bundle, pending: bundle.pending.filter((p) => !isWolfMessage(p)) };
  const lead =
    found.length === 0 ? undefined : (
      // The one scroll container of these rows; focusable so the keyboard can scroll a long text.
      <div
        data-testid="wolf-message-rows"
        role="region"
        aria-label="Messages waiting for you"
        // A scroll container: the keyboard needs focus on it to scroll.
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        tabIndex={0}
        className="flex max-h-[calc(var(--dvh)*0.4)] flex-col gap-1 overflow-y-auto"
      >
        {found.map((m) => (
          <WolfMessageRow key={m.id} message={m} state={now.get(m.id)} />
        ))}
      </div>
    );
  return { cards, count: found.length, lead };
}

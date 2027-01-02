"use client";

/**
 * The rows of the chat bar that wait on the owner: hand-offs (handoff-row.tsx), tool calls (tool-ask-row.tsx), then wolf-to-wolf messages (work-wolfpack-4M8l0cf). A message
 * goes to the hub with the owner's sign-in, never to wolfd. A decided one says so for a moment and goes, without waiting for wolfd to close
 * its card.
 */
import { useEffect, type ReactNode } from "react";
import type { PendingCard } from "@wolfpack/protocol";
import { isWolfMessage, wolfMessageOf, type WolfMessageCard } from "./wolf-message";
import { useWritesEnabled } from "../../app/app";
import { decideMessage, useMessagePresses, type MessagePress } from "../../needs-you/message-press";
import { useMessageDecision } from "../../query/needs-you-hooks";
import { isHandoffCard } from "./handoff";
import { handoffDemoCards } from "./handoff-demo";
import { HandoffRow, showHandoffRows, type HandoffSession } from "./handoff-row";
import { demoDecision, isDemoMessage, messageDemoCards } from "./message-demo";
import { OwnerActionRow } from "./owner-action-row";
import { demoAskCard, surfaceDemoAskIds } from "../../tool-ask/demo";
import { toolAskIdOf } from "../../tool-ask/card-meta";
import { ToolAskRow } from "./tool-ask-row";

function WolfMessageRow({ message, state }: { message: WolfMessageCard; state: MessagePress | undefined }) {
  const hub = useMessageDecision();
  const writes = useWritesEnabled();
  const { id } = message;
  const send = () => (isDemoMessage(id) ? demoDecision(id, "sent") : hub(id, "send"));
  const decline = () => (isDemoMessage(id) ? demoDecision(id, "declined") : hub(id, "decline"));
  return (
    <OwnerActionRow
      heading={`${message.from} → ${message.to}: `}
      text={message.text}
      labels={{
        send: "Send",
        toggle: `message from ${message.from} to ${message.to}`,
        confirm: `Send message to ${message.to}`,
        decline: `Decline message to ${message.to}`,
      }}
      busy={state?.busy}
      outcome={state?.outcome}
      error={state?.error}
      disabled={!writes && !isDemoMessage(id)}
      onSend={() => void decideMessage(id, "send", send)}
      onDecline={() => void decideMessage(id, "decline", decline)}
    />
  );
}

/** The one scroll container of the rows. While it has hand-offs on screen the thread page leaves them to it. */
function Rows({ thread, handoffs, children }: { thread: string; handoffs: boolean; children: ReactNode }) {
  useEffect(() => (handoffs ? showHandoffRows(thread) : undefined), [thread, handoffs]);
  return (
    // Focusable so the keyboard can scroll a long text.
    <div
      data-testid="owner-action-rows"
      role="region"
      aria-label="Waiting for you"
      // A scroll container: the keyboard needs focus on it to scroll.
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      tabIndex={0}
      className="flex max-h-[calc(var(--dvh)*0.4)] flex-col gap-1 overflow-y-auto"
    >
      {children}
    </div>
  );
}

/**
 * Splits the row cards out of `bundle`: the other cards, how many messages and tool calls still wait (hand-offs are not counted), and the
 * rows themselves (absent when there are none). `thread` names the thread `bundle` and `session` belong to.
 */
export function useOwnerRows<T extends { pending: PendingCard[] }>(
  bundle: T,
  thread: string,
  session: HandoffSession,
): { cards: T; count: number; lead: ReactNode } {
  const now = useMessagePresses();
  const handoffs = [...bundle.pending.filter(isHandoffCard), ...handoffDemoCards()].sort((a, b) => String(a.raisedAt).localeCompare(String(b.raisedAt)));
  const messages = [...bundle.pending.filter(isWolfMessage), ...messageDemoCards()].map(wolfMessageOf).filter((m) => !now.get(m.id)?.gone);
  const asks = [...bundle.pending, ...surfaceDemoAskIds().map(demoAskCard)].filter((p) => toolAskIdOf(p.card));
  const cards = { ...bundle, pending: bundle.pending.filter((p) => !isWolfMessage(p) && !isHandoffCard(p) && !toolAskIdOf(p.card)) };
  const lead =
    handoffs.length + asks.length + messages.length === 0 ? undefined : (
      <Rows thread={thread} handoffs={handoffs.length + asks.length > 0}>
        {handoffs.map((c) => (
          <HandoffRow key={c.callId} card={c} session={session} />
        ))}
        {asks.map((c) => (
          <ToolAskRow key={c.callId} card={c} />
        ))}
        {messages.map((m) => (
          <WolfMessageRow key={m.id} message={m} state={now.get(m.id)} />
        ))}
      </Rows>
    );
  return { cards, count: messages.length + asks.length, lead };
}

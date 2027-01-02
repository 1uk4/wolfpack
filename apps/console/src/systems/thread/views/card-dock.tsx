"use client";
// The cards waiting above the composer. Wide: the stack is open; phone (or collapsed): the "N cards waiting" banner.
import { useRef, useState } from "react";
import type { ReactNode } from "react";
import type { PendingCard } from "@wolfpack/protocol";
import { useIsWide } from "../../../shared/ui/use-media";
import type { ThreadSession } from "../model/session";
import { isHandoffCard } from "../../../shared/chat-bar/rows/handoff";
import { HandoffRow, useHandoffRowsShown, type HandoffSession } from "../../../shared/chat-bar/rows/handoff-row";
import { isWolfMessage } from "../../../shared/chat-bar/rows/wolf-message";
import { ToolAskRow } from "../../../shared/chat-bar/rows/tool-ask-row";
import { toolAskIdOf } from "../../../shared/tool-ask/card-meta";
import { CardBanner } from "./card-banner";
import { CardView } from "./card-registry";

export function CardDock({
  cards: all,
  onAnswer,
  onSkip,
  threadId,
  session,
}: {
  cards: readonly PendingCard[];
  onAnswer(callId: string, answers: Parameters<ThreadSession["answerCard"]>[1]): Promise<void>;
  onSkip(callId: string): Promise<void>;
  /** With `session`: draw the row cards here while the chat bar is not showing this thread's rows. */
  threadId?: string;
  session?: HandoffSession;
}): ReactNode {
  const cards = all.filter((c) => !c.card.paged && !isWolfMessage(c) && !isHandoffCard(c) && !toolAskIdOf(c.card)); // paged asks have their own sheet (ask/AskSheet), rows the chat bar
  const inBar = useHandoffRowsShown(threadId ?? "");
  const rows = session && !inBar ? all.filter((c) => isHandoffCard(c) && c.card.meta?.["row"] === "handoff") : [];
  const asks = session && !inBar ? all.filter((c) => toolAskIdOf(c.card)) : [];
  const wide = useIsWide();
  const [toggled, setToggled] = useState<boolean | null>(null);
  const [acting, setActing] = useState<ReadonlySet<string>>(new Set());
  const open = toggled ?? wide;
  const inflight = useRef(new Set<string>()); // a ref, so a second click in the same tick sees the first
  const run = (callId: string, act: () => Promise<void>) => {
    if (inflight.current.has(callId)) return;
    inflight.current.add(callId);
    setActing((a) => new Set(a).add(callId));
    void act()
      .catch(() => {})
      .finally(() => {
        inflight.current.delete(callId);
        setActing((a) => {
          const n = new Set(a);
          n.delete(callId);
          return n;
        });
      });
  };
  if (cards.length + rows.length + asks.length === 0) return null;
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-3 pb-2">
      {session && rows.map((c) => <HandoffRow key={c.callId} card={c} session={session} />)}
      {asks.map((c) => (
        <ToolAskRow key={c.callId} card={c} />
      ))}
      {cards.length > 0 && <CardBanner count={cards.length} open={open} onToggle={() => setToggled(!open)} />}
      {cards.length > 0 && open && (
        <ul aria-label="Waiting for you" className="flex max-h-[calc(var(--dvh)*0.5)] flex-col gap-2 overflow-y-auto">
          {cards.map((c) => (
            <li key={c.callId}>
              <CardView
                pending={c}
                busy={acting.has(c.callId)}
                onAnswer={(a) => run(c.callId, () => onAnswer(c.callId, a))}
                onSkip={() => run(c.callId, () => onSkip(c.callId))}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

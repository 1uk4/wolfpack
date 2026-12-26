"use client";
// The cards waiting above the composer. Wide: the stack is open; phone (or collapsed): the "N cards waiting" banner.
import { useRef, useState } from "react";
import type { ReactNode } from "react";
import type { PendingCard } from "@wolfpack/protocol";
import { useIsWide } from "../../../shared/ui/use-media";
import type { ThreadSession } from "../model/session";
import { isWolfMessage } from "../../../shared/chat-bar/rows/wolf-message";
import { CardBanner } from "./card-banner";
import { CardView } from "./card-registry";

export function CardDock({
  cards: all,
  onAnswer,
  onSkip,
}: {
  cards: readonly PendingCard[];
  onAnswer(callId: string, answers: Parameters<ThreadSession["answerCard"]>[1]): Promise<void>;
  onSkip(callId: string): Promise<void>;
}): ReactNode {
  const cards = all.filter((c) => !c.card.paged && !isWolfMessage(c)); // paged asks have their own sheet (ask/AskSheet), message rows the chat bar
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
  if (cards.length === 0) return null;
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-3 pb-2">
      <CardBanner count={cards.length} open={open} onToggle={() => setToggled(!open)} />
      {open && (
        <ul aria-label="Waiting for you" className="flex max-h-[50vh] flex-col gap-2 overflow-y-auto">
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

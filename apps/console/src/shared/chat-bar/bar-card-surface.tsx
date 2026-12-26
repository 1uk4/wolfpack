"use client";

/**
 * The floating bar's card surface: the attached thread's pending card (oldest first, "1 of N"), a superseded card for a
 * moment after the owner replied in free text, or else a short peek of the last reply. Props in, the shared session out, so the
 * phone's full-screen sheet can host the same component. Answer / skip go through the thread's session, like a card on the page.
 * A card the simple form cannot show (a paged questionnaire) opens its thread in a pane instead (F17e: paged asks come to the page first).
 */
import { useRef, useState } from "react";
import { XIcon } from "lucide-react";
import type { CardAnswers } from "@wolfpack/protocol";
import type { ThreadSession } from "../../systems/thread/model/session";
import { CardView, cardKindOf } from "../../systems/thread/views/card-registry";
import { MessageResponse } from "../ui/message";
import type { AttachedRef } from "../thread/chat-bar";
import type { BarCards } from "./chat-bar-cards";
import { useOpenThread } from "./bar-open";

export function BarCardSurface({ target, cards, session }: { target: AttachedRef; cards: BarCards; session: Pick<ThreadSession, "answerCard" | "skipCard"> }) {
  const open = useOpenThread();
  const [busy, setBusy] = useState<string | null>(null);
  const keyNow = useRef("");
  const inflight = useRef(false); // a ref: a second click in the same tick must see the first
  keyNow.current = `${target.wolf}:${target.threadId}`;
  const { superseded, peek, error, setError } = cards;
  const pending = cards.pending.filter((p) => !p.card.paged); // paged asks live in the ask dock (BarAsk), not here
  const openThread = () => open(target.threadId);

  const resolve = async (callId: string, answers?: CardAnswers) => {
    if (inflight.current) return;
    inflight.current = true;
    setBusy(callId);
    setError(null);
    const key = `${target.wolf}:${target.threadId}`;
    try {
      await (answers ? session.answerCard(callId, answers) : session.skipCard(callId));
      if (key === keyNow.current) cards.settle(callId); // the bar may have moved to another thread meanwhile
    } catch (err) {
      if (key === keyNow.current) setError(err instanceof Error ? err.message : `Could not send the ${answers ? "answer" : "skip"}.`);
    } finally {
      inflight.current = false;
      setBusy(null);
    }
  };

  const first = pending[0];
  return (
    <>
      {first && (
        <div data-testid="bar-card" data-call-id={first.callId} className="max-h-[60vh] overflow-y-auto rounded-xl bg-card">
          {pending.length > 1 && (
            <div data-testid="bar-card-counter" className="px-3 pt-2 font-ui text-[11px] text-muted-foreground">
              1 of {pending.length}
            </div>
          )}
          <div className="p-2">
            <CardView
              key={first.callId}
              pending={first}
              busy={busy === first.callId}
              onAnswer={(a) => void resolve(first.callId, a)}
              onSkip={() => void resolve(first.callId)}
            />
          </div>
          {cardKindOf(first.card) !== "simple" && (
            <button type="button" data-testid="bar-card-open" onClick={openThread} className="px-3 pb-2 font-ui text-xs text-primary underline max-md:min-h-11">
              Open thread
            </button>
          )}
        </div>
      )}
      {error && (
        <p role="alert" data-testid="bar-card-error" className="rounded-xl border bg-card px-3 py-1.5 font-ui text-xs text-destructive">
          {error}
        </p>
      )}
      {!first &&
        superseded.map((s) => (
          <div key={s.callId} data-testid="bar-card-superseded" className="rounded-xl bg-card px-3 py-2 font-ui text-xs text-muted-foreground">
            Replaced by your message{s.card.title ? `: ${s.card.title}` : ""}
          </div>
        ))}
      {!first && superseded.length === 0 && peek && (
        <div data-testid="bar-peek" className="relative rounded-xl border bg-card px-3 py-2">
          <div data-testid="bar-peek-text" className="relative max-h-[4.5rem] overflow-hidden pr-6 text-sm">
            <MessageResponse>{peek}</MessageResponse>
            <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-4 bg-gradient-to-t from-card to-transparent" />
          </div>
          <div className="mt-1 flex gap-3 font-ui text-xs">
            <button type="button" data-testid="bar-peek-open" className="text-primary underline" onClick={openThread}>
              Open thread
            </button>
          </div>
          <button
            type="button"
            aria-label="Dismiss"
            data-testid="bar-peek-dismiss"
            onClick={cards.dismissPeek}
            className="absolute right-1.5 top-1.5 rounded p-1 text-muted-foreground hover:bg-accent"
          >
            <XIcon className="size-3.5" />
          </button>
        </div>
      )}
    </>
  );
}

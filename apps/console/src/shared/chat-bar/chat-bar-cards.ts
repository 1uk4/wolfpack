"use client";

/**
 * What the floating bar knows about its attached thread's cards and last reply. The bar shares the thread's live session (one stream with a
 * pane showing the same thread), so the cards and the newest messages come from its snapshot instead of REST refetches. All state is keyed by
 * the target: a different target reads as empty at once, so thread A's cards can never be shown (or answered) on thread B.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { Card, PendingCard } from "@wolfpack/protocol";
import type { ViewMessage } from "../../systems/thread/model/view-types";
import { isHandoffCard } from "./rows/handoff";

/** A card the owner's free text just closed: shown as superseded for a moment. */
interface SupersededCard {
  callId: string;
  card: Card;
}

export interface BarCards {
  /** Pending cards, oldest first. */
  pending: PendingCard[];
  /** The last assistant reply, once a turn has ended and until sent / dismissed / a card is settled / a turn starts. */
  peek: string | null;
  superseded: SupersededCard[];
  /** The last answer / skip failure (kept visible even when the session drops the card). */
  error: string | null;
  setError: (m: string | null) => void;
  dismissPeek: () => void;
  /** A card was answered or skipped here: drop it at once. */
  settle: (callId: string) => void;
  /** The owner sent free text: pending cards close as superseded, except those that stay (the wolf does the same), the peek goes. */
  replied: () => void;
}

/** A staying or subagent's questionnaire, a hand-off confirmation and an owner action row are not closed by the owner's plain message; the thread's own cards are. */
export const isSupersedable = (p: Pick<PendingCard, "source"> & { card?: { tool: string; meta?: Record<string, unknown> | undefined } }): boolean =>
  p.source?.kind !== "subagent" && p.card?.meta?.["stays"] !== true && !p.card?.meta?.["row"] && !(p.card && isHandoffCard({ card: p.card }));

const textOf = (m: ViewMessage): string =>
  m.parts
    .filter((p) => p.type === "text")
    .map((p) => p.text ?? "")
    .join("");

/** The reply to the owner's latest message: the newest assistant text after the last user message (walks back past tool-only messages). */
export function lastReplyOf(messages: readonly ViewMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role === "user") return null;
    const t = textOf(m);
    if (t.trim() !== "") return t;
  }
  return null;
}

const SUPERSEDED_MS = 4000;

interface Bundle {
  key: string;
  peekOn: boolean;
  superseded: SupersededCard[];
  error: string | null;
}
const fresh = (key: string): Bundle => ({ key, peekOn: false, superseded: [], error: null });

/** `key` names the target (`wolf:threadId`); `session` is what the shared live session holds for it. */
export function useBarCards(key: string, session: { cards: readonly PendingCard[]; messages: readonly ViewMessage[] }, working: boolean): BarCards {
  const [bundle, setBundle] = useState<Bundle>(() => fresh(key));
  const [goneState, setGone] = useState<{ key: string; ids: ReadonlySet<string> }>({ key, ids: new Set() });
  const keyRef = useRef(key);
  keyRef.current = key;
  const b = bundle.key === key ? bundle : fresh(key);
  const gone = goneState.key === key ? goneState.ids : new Set<string>();
  // An id the session no longer holds is forgotten (it settled for real): stop filtering it.
  const held = session.cards.map((c) => c.callId).join("|");
  useEffect(() => {
    setGone((g) => {
      if (g.key !== key) return g;
      const ids = new Set(session.cards.map((c) => c.callId));
      const next = new Set([...g.ids].filter((id) => ids.has(id)));
      return next.size === g.ids.size ? g : { key, ids: next };
    });
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `held` is the cards' identity
  }, [held, key]);
  const pending = session.cards.filter((c) => !gone.has(c.callId));
  const pendingRef = useRef<readonly PendingCard[]>(pending);
  pendingRef.current = pending;

  const update = useCallback((k: string, f: (x: Bundle) => Bundle) => {
    if (k !== keyRef.current) return;
    setBundle((x) => f(x.key === k ? x : fresh(k)));
  }, []);

  // A turn ending arms the peek; a turn starting clears it.
  const was = useRef(working);
  useEffect(() => {
    if (was.current && !working) update(keyRef.current, (x) => ({ ...x, peekOn: true }));
    else if (!was.current && working) update(keyRef.current, (x) => ({ ...x, peekOn: false }));
    was.current = working;
  }, [working, update]);

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
  }, [key]);

  const hide = useCallback(
    (ids: readonly string[]) => setGone((g) => ({ key: keyRef.current, ids: new Set([...(g.key === keyRef.current ? g.ids : []), ...ids]) })),
    [],
  );
  const settle = useCallback(
    (callId: string) => {
      hide([callId]);
      update(keyRef.current, (x) => ({ ...x, peekOn: false, error: null }));
    },
    [hide, update],
  );
  const replied = useCallback(() => {
    const k = keyRef.current;
    // A plain message supersedes only this thread's own cards: a subagent's questionnaire stays queued.
    const closing = pendingRef.current.filter(isSupersedable);
    hide(closing.map((p) => p.callId));
    update(k, (x) => ({ ...x, peekOn: false, error: null, superseded: closing.map((p) => ({ callId: p.callId, card: p.card })) }));
    if (closing.length === 0) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => update(k, (x) => ({ ...x, superseded: [] })), SUPERSEDED_MS);
  }, [hide, update]);
  const dismissPeek = useCallback(() => update(keyRef.current, (x) => ({ ...x, peekOn: false })), [update]);
  const setError = useCallback((m: string | null) => update(keyRef.current, (x) => ({ ...x, error: m })), [update]);

  return {
    pending,
    peek: b.peekOn && pending.every((p) => p.card.meta?.["row"]) ? lastReplyOf(session.messages) : null,
    superseded: b.superseded,
    error: b.error,
    setError,
    dismissPeek,
    settle,
    replied,
  };
}

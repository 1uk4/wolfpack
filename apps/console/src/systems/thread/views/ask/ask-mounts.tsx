"use client";
// Where the paged ask sheet is mounted: only in the floating bar (slot "chatbar.ask"); the Thread page has no dock sheet.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useIsWide } from "../../../../shared/ui/use-media";
import type { PendingCard } from "@wolfpack/protocol";
import { useMemo } from "react";
import { useComposerDeps, useDraftPort, useThreadApi } from "../../hooks";
import { useRuntime } from "../../../../shared/app/app";
import { useWantedCall } from "../../../../shared/chat-bar/run/wanted-card";
import { createDrafts } from "../../model/drafts";
import { appendTranscript } from "../../model/dictation";
import { useSharedThreadSession } from "../../model/session";
import { AskSheet, type KeptAsk } from "./ask-sheet";
import { setAskOpened, useAskOpened, useSupersededAsks } from "../../../../shared/chat-bar/ask-note";
import { dockIndex } from "../../model/ask-dock";
import { isHandoffCard } from "../../../../shared/chat-bar/rows/handoff";
import { useAskDemo } from "../../../../shared/chat-bar/ask-demo";

/** The oldest paged card waiting on the thread (wolfd order); the cursor is the call id, so a refetch never jumps to another card. */
export const firstPaged = (cards: readonly PendingCard[]): PendingCard | undefined => cards.find((c) => c.card.paged && !isHandoffCard(c));

export const isOwnCard = (c: PendingCard, threadId: string): boolean => (!c.threadId || c.threadId === threadId) && c.source?.kind !== "subagent";

/**
 * The paged cards that can still be answered. Of the thread's own unmarked ones only the newest counts: a new one replaces them
 * (the server only tells us later, and their answers would be refused as gone). Questionnaires that stay are all kept.
 * Cards of a subagent or another thread are separate queues and stay.
 */
export function livePaged(cards: readonly PendingCard[], threadId: string, wanted?: string | null): PendingCard[] {
  const paged = cards.filter((c) => c.card.paged && !isHandoffCard(c));
  const own = (c: PendingCard) => isOwnCard(c, threadId);
  const newest = paged.filter(own).at(-1);
  return paged.filter((c) => !own(c) || c === newest || c.card.meta?.["stays"] === true || c.callId === wanted);
}

const keptAsks = new WeakMap<object, Map<string, Map<string, KeptAsk>>>();
function keptOf(client: object, threadId: string): Map<string, KeptAsk> {
  const threads = keptAsks.get(client) ?? new Map<string, Map<string, KeptAsk>>();
  keptAsks.set(client, threads);
  const asks = threads.get(threadId) ?? new Map<string, KeptAsk>();
  threads.set(threadId, asks);
  return asks;
}

export function Sheet({
  threadId,
  cards: realCards,
  onSkip,
  inBar = false,
}: {
  threadId: string;
  cards: readonly PendingCard[];
  onSkip(callId: string): void;
  /** Rendered by the floating or docked bar: on a wide screen the sheet opens expanded in the bar's own frame. */ inBar?: boolean;
}): ReactNode {
  // Dev fixture (wolfpack.dev.askDemo): a sample card joins the real ones at this source; empty unless the flag is set.
  const demo = useAskDemo(threadId);
  const cards = useMemo(() => (demo.length ? [...realCards, ...demo] : realCards), [realCards, demo]);
  const closed = useSupersededAsks();
  const call = useWantedCall(threadId);
  const wanted = inBar ? call : null;
  const paged = livePaged(cards, threadId, wanted).filter((c) => !closed.has(c.callId));
  // The cursor is the call id, so a refetch or a settle elsewhere never jumps to another card.
  const [cursor, setCursor] = useState<string | null>(wanted);
  useEffect(() => {
    if (wanted) setCursor(wanted);
  }, [wanted]);
  // Cards the owner put away (TH-11.5, .17): a reopen strip stands in; a new card opens expanded.
  const [away, setAway] = useState<ReadonlySet<string>>(new Set());
  // In the bar the questionnaire shows only after the owner opens it (badge or minimized icon); an arriving card never opens it.
  const barOpen = useAskOpened(threadId);
  // TH-11.18: each card keeps its answers, page and note while another is shown; cards no longer queued lose theirs.
  const kept = keptOf(useRuntime(), threadId);
  if (cards.length) for (const id of [...kept.keys()]) if (!cards.some((c) => c.callId === id)) kept.delete(id);
  const wide = useIsWide();
  const port = useDraftPort();
  const { dictationEnv } = useComposerDeps();
  const drafts = useMemo(() => createDrafts(port), [port]);
  // TH-11.17: the note goes to the thread's normal draft once, then leaves the card.
  const handOff = (note: string) => {
    if (note.trim() === "") return;
    void drafts.load(threadId).then((old) => {
      drafts.set(threadId, appendTranscript(old, note.trim()));
      return drafts.flush();
    });
  };
  // TH-14.24: the composer taking focus (the page's field or the bar's) folds the open ask; the reopen strip stands in.
  const openId = useRef<string | null>(null);
  openId.current = paged.length === 0 ? null : paged[dockIndex(paged, cursor)]!.callId;
  useEffect(() => {
    const onFocus = (e: Event) => {
      const t = e.target as Element | null;
      const id = openId.current;
      // The bar's composer in note mode IS this ask's note box and Next/Submit: focusing it (a pointer press on Send) must not fold the ask.
      if (id && !t?.closest?.("[data-ask-note]") && t?.closest?.('[data-chat-composer], [data-testid="composer-field"]')) {
        setAway((a) => new Set(a).add(id));
        if (inBar) setAskOpened(threadId, false);
      }
    };
    document.addEventListener("focusin", onFocus);
    return () => document.removeEventListener("focusin", onFocus);
  }, [inBar, threadId]);
  const none = paged.length === 0;
  useEffect(() => {
    if (none && inBar) setAskOpened(threadId, false);
  }, [none, inBar, threadId]);
  if (none) return null;
  const at = dockIndex(paged, cursor);
  const p = paged[at]!;
  const go = (d: number) => setCursor(paged[(at + d + paged.length) % paged.length]!.callId);
  const own = !p.threadId || p.threadId === threadId;
  const putAway = () => {
    setAway((a) => new Set(a).add(p.callId));
    if (inBar) setAskOpened(threadId, false);
  };
  const sheet = (
    <AskSheet
      key={p.callId}
      drafts={drafts}
      {...(inBar && wide ? { bare: true } : {})}
      threadId={p.threadId || threadId}
      pending={p}
      {...(dictationEnv ? { dictationEnv } : {})}
      {...(kept.has(p.callId) ? { kept: kept.get(p.callId)! } : {})}
      onKeep={(k) => kept.set(p.callId, k)}
      onCollapse={(note) => {
        handOff(note);
        putAway();
      }}
      {...(own ? { onSkip: () => onSkip(p.callId) } : { skipForeign: true })}
      queue={{ index: at, total: paged.length, who: own ? "you" : p.threadId, onPrev: () => go(-1), onNext: () => go(1) }}
    />
  );
  // No strip, no modal: collapsed, the bar's badge is the only way back.
  if (inBar ? !barOpen : away.has(p.callId)) return null;
  // The bar hosts the questionnaire on a wide screen (old chat-bar look: ask on top, composer below, one wolf-colour frame).
  if (inBar && wide) {
    return (
      <div
        data-testid="ask-sheet-host"
        className="flex min-h-0 flex-1 basis-auto flex-col overflow-clip bg-card"
        style={{ maxHeight: "calc(var(--dvh) * 0.55)" }}
      >
        {sheet}
      </div>
    );
  }
  return <div className="mx-auto w-full max-w-3xl px-3 pb-2">{sheet}</div>;
}

function BarInner({ threadId }: { threadId: string }): ReactNode {
  const api = useThreadApi();
  if (!api) return null;
  return <BarBound api={api} threadId={threadId} />;
}
function BarBound({ api, threadId }: { api: NonNullable<ReturnType<typeof useThreadApi>>; threadId: string }): ReactNode {
  const { session, snapshot } = useSharedThreadSession(api, threadId);
  return <Sheet inBar threadId={threadId} cards={snapshot.cards} onSkip={(c) => void session.skipCard(c)} />;
}

/** The floating bar's slot view ("chatbar.ask"): the sheet for the attached thread. */
export function AskBarSlot({ threadId }: { wolf: string; threadId: string }): ReactNode {
  return <BarInner threadId={threadId} />;
}

"use client";
import { useEffect, useEffectEvent, useRef, useSyncExternalStore, type ReactNode } from "react";
import type { PendingCard } from "@wolfpack/protocol";
import { getNewestPage } from "../../../systems/thread/api";
import { useSharedThreadSession } from "../../../systems/thread/model/session";
import { useFrameThreadApi } from "../../shell/frame-data";
import type { AttachedRef } from "../../thread/chat-bar";
import { setAskOpened, useAskOpened } from "../ask-note";
import { useAttachedThread, type AttachedThreadApi } from "../attached-thread";
import { isHandoffCard } from "../rows/handoff";

const GONE = "This question is gone";

interface WantedCard {
  seq: number;
  wolf: string;
  threadId: string;
  callId: string;
  former?: { ref: AttachedRef | null; minimized: boolean } | undefined;
  done?: boolean;
  gone?: string;
}

let wanted: WantedCard | null = null;
let seq = 0;
const subs = new Set<() => void>();
const set = (next: WantedCard | null): void => {
  wanted = next;
  for (const f of [...subs]) f();
};
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => void subs.delete(f);
};
const useWanted = (): WantedCard | null =>
  useSyncExternalStore(
    subscribe,
    () => wanted,
    () => null,
  );

export function requestCard(wolf: string, threadId: string, callId: string): void {
  set({ seq: ++seq, wolf, threadId, callId, former: wanted?.former });
}
export function wantedAnswered(callId: string): void {
  if (wanted?.callId === callId && !wanted.gone) set({ ...wanted, done: true });
}
export function wantedRefused(callId: string, why: string = GONE): void {
  if (wanted?.callId === callId) set({ ...wanted, gone: why });
}
export function resetWantedCard(): void {
  set(null);
}

export function useWantedCall(threadId: string): string | null {
  const w = useWanted();
  return w && !w.gone && w.threadId === threadId ? w.callId : null;
}

export function useWantedPending(threadId: string, pending: readonly PendingCard[]): PendingCard[] {
  const id = useWantedCall(threadId);
  return pending.filter((p) => p.callId === id && !p.card.paged);
}

export function useWantedSheet(cards: readonly PendingCard[], sheet: boolean, open: (forCard: boolean) => void, close: (open: boolean) => void): void {
  const opened = useRef(false);
  const callId = cards[0]?.callId;
  const follow = useEffectEvent(() => {
    if (!callId) {
      if (opened.current) close(false);
      opened.current = false;
    } else if (!opened.current) {
      opened.current = true;
      open(true);
    } else if (!sheet) wantedAnswered(callId);
  });
  useEffect(() => follow(), [callId, sheet]);
}

export function WantedGone(): ReactNode {
  const w = useWanted();
  if (!w?.gone) return null;
  return (
    <div role="status" data-testid="wanted-gone" className="mb-1.5 flex items-center justify-between gap-2 rounded-lg border bg-card px-3 font-ui text-sm">
      <span className="min-w-0">{w.gone}</span>
      <button type="button" onClick={() => set({ ...w, done: true })} className="min-h-11 shrink-0 px-2 underline">
        Back
      </button>
    </div>
  );
}

export function WantedCardWatch(): ReactNode {
  const w = useWanted();
  const api = useAttachedThread();
  const threadApi = useFrameThreadApi();
  return w && api && threadApi ? <Watch key={w.seq} w={w} api={api} threadApi={threadApi} /> : null;
}

function Watch({ w, api, threadApi }: { w: WantedCard; api: AttachedThreadApi; threadApi: NonNullable<ReturnType<typeof useFrameThreadApi>> }): null {
  const { session, snapshot } = useSharedThreadSession(threadApi, w.threadId);
  const card = snapshot.cards.find((c) => c.callId === w.callId);
  const askOpen = useAskOpened(w.threadId);
  const at = api.attached?.threadId;
  const apiRef = useRef(api);
  apiRef.current = api;
  const seen = useRef({ there: false, listed: false, had: false, open: false });

  const back = () => {
    const a = apiRef.current;
    set(null);
    setAskOpened(w.threadId, false);
    if (!w.former) return;
    if (w.former.ref) a.attach(w.former.ref);
    else a.detach();
    a.setMinimized(w.former.minimized || a.minimized, false);
  };
  const read = (first: boolean) =>
    void getNewestPage(threadApi, w.threadId).then(
      (d) => {
        if (wanted?.seq !== w.seq || wanted.gone) return;
        if (d.pendingCards?.some((c) => c.callId === w.callId)) {
          seen.current.listed = true;
          if (first) session.applyDetail(d);
        } else if (seen.current.listed) back();
        else wantedRefused(w.callId);
      },
      () => {
        if (first && wanted?.seq === w.seq && !seen.current.had) wantedRefused(w.callId, "Could not load this question");
      },
    );

  const start = useEffectEvent(() => {
    w.former ??= { ref: api.attached, minimized: api.minimized };
    api.attach({ wolf: w.wolf, threadId: w.threadId });
    api.setMinimized(false, false);
    setAskOpened(w.threadId, false);
    read(true);
  });
  useEffect(() => start(), []);
  useEffect(() => {
    if (at === w.threadId) seen.current.there = true;
    else if (seen.current.there) set(null);
  }, [at, w.threadId]);
  const finish = useEffectEvent(() => {
    if (w.done) back();
  });
  useEffect(() => finish(), [w.done]);
  const listed = !!card;
  const recheck = useEffectEvent((there: boolean) => {
    if (there) seen.current.had = true;
    else if (seen.current.had) read(false);
  });
  useEffect(() => recheck(listed), [listed]);
  useEffect(() => {
    const s = seen.current;
    if (!s.there || at !== w.threadId || !card || w.done || wanted?.seq !== w.seq) return;
    if (api.minimized) {
      if (s.open) back();
    } else if (!card.card.paged || isHandoffCard(card)) s.open = true;
    else if (askOpen) s.open = true;
    else if (s.open) back();
    else setAskOpened(w.threadId, true);
  });
  return null;
}

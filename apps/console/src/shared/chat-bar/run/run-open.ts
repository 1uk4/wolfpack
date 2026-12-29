"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AttachedRef } from "../../thread/chat-bar";
import { isLoopRunId } from "../../thread/loop-run";

const listeners = new Set<(threadId: string) => void>();

export function onRunOpen(listener: (threadId: string) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function openRunInChat(threadId: string): void {
  for (const l of listeners) l(threadId);
}

export function useRunReturn(attached: AttachedRef | null, attach: (ref: { wolf: string; threadId: string }) => void): AttachedRef | null {
  const [back, setBack] = useState<{ to: AttachedRef; run: string } | null>(null);
  const attachedId = attached?.threadId ?? null;
  const live = useRef({ attached, attach, back });
  live.current = { attached, attach, back };
  const open = useCallback((run: string) => {
    const { attached: from, attach: go, back: held } = live.current;
    const wolf = run.slice(0, Math.max(0, run.indexOf("/")));
    if (!wolf || from?.threadId === run) return;
    const to = from && isLoopRunId(from.threadId) ? held?.to : from;
    setBack(to ? { to, run } : null);
    go({ wolf, threadId: run });
  }, []);
  useEffect(() => onRunOpen(open), [open]);
  useEffect(() => {
    if (live.current.back && live.current.back.run !== attachedId) setBack(null);
  }, [attachedId]);
  return back && back.run === attachedId ? back.to : null;
}

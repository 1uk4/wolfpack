"use client";
import type { ThreadContext } from "@wolfpack/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ThreadApi } from "../api";

/** While a compaction runs, the context is read again this often: the fallback for a wolfd that does not announce `context-changed`. */
export const COMPACT_POLL_MS = 3000;

/**
 * The thread's context numbers. Read when the page opens and whenever `refreshKey` changes (a turn ended, the stream
 * reconnected), after the owner's own actions (`refresh`), and every few seconds while a compaction is running.
 * A failed read keeps the last numbers. Absent on a source that cannot read them.
 */
export function useThreadContext(api: ThreadApi, id: string, refreshKey: string): { context: ThreadContext | null; refresh: () => Promise<void> } {
  const [context, setContext] = useState<ThreadContext | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const refresh = useCallback(async (): Promise<void> => {
    if (!api.getContext) return;
    try {
      const next = await api.getContext(id);
      if (live.current) setContext(next);
    } catch {
      /* the last numbers stay */
    }
  }, [api, id]);
  useEffect(() => {
    void refresh();
  }, [refresh, refreshKey]);
  const compacting = context?.compacting === true;
  useEffect(() => {
    if (!compacting) return;
    const timer = setInterval(() => void refresh(), COMPACT_POLL_MS);
    return () => clearInterval(timer);
  }, [compacting, refresh]);
  return { context, refresh };
}

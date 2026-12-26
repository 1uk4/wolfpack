"use client";
import { useEffect, useRef, useState } from "react";
import type { MemoryLoaders } from "../hooks";
import type { pendingNotice } from "../../../shared/activity-feed/memory-tab";

type Pending = Parameters<typeof pendingNotice>[0];

export interface MemoryReads {
  /** Each wolf's stuck-saves summary (its memory status), read once per wolf. A wolf that did not answer shows nothing. */
  pending: Record<string, Pending>;
  /** The curator queue length and when it was read (the curator plan); null until read, or when the hub did not answer. */
  queue: { queued: number; readAt: number } | null;
}

/**
 * The Memory tab's two reads, each taken ONCE while the tab is open: the curator queue, and the memory status of each wolf the first time it
 * is seen. Everything after that arrives as events (the old 30 s per-wolf poll is gone). A failed read is dropped; the tab shows what it has.
 */
export function useMemoryReads(loaders: MemoryLoaders, wolves: readonly string[], active: boolean): MemoryReads {
  const [pending, setPending] = useState<MemoryReads["pending"]>({});
  const [queue, setQueue] = useState<MemoryReads["queue"]>(null);
  const asked = useRef(new Set<string>());
  const queueAsked = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const names = wolves.join("\n");

  useEffect(() => {
    if (!active) return;
    if (!queueAsked.current) {
      queueAsked.current = true;
      loaders.curationPlan().then(
        (p) => {
          if (mounted.current) setQueue({ queued: p.queued, readAt: Date.now() });
        },
        () => {
          queueAsked.current = false;
        },
      );
    }
    for (const name of names ? names.split("\n") : []) {
      if (asked.current.has(name)) continue;
      asked.current.add(name);
      loaders.memoryStatus(name).then(
        (s) => {
          if (mounted.current) setPending((cur) => ({ ...cur, [name]: s.pending }));
        },
        () => {
          asked.current.delete(name);
        },
      );
    }
  }, [loaders, names, active]);

  return { pending, queue };
}

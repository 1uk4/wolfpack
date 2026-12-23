"use client";
import { useEffect, useMemo, useRef } from "react";
import type { SubagentSummary } from "@wolfpack/protocol";
import { useServiceQuery } from "../../../shared/query/hooks";
import { queries } from "../service";

const NONE: SubagentSummary[] = [];

export interface ChildrenState {
  children: SubagentSummary[];
  /** The last read failed and nothing has loaded yet. */
  error: boolean;
  refresh(): void;
}

/**
 * The children of thread `id`. A query in the shared cache: the hub's `thread.child-updated` event for this thread (and a stream reconnect)
 * invalidates it (thread/service.ts `events`), so nothing polls. `turnKey` changes on every status change and reads once more.
 * `parentBusy` is accepted for the callers' sake and no longer needed: a spawn announces itself.
 */
export function useSubagentChildren(
  read: ((id: string) => Promise<SubagentSummary[]>) | undefined,
  id: string,
  turnKey?: unknown,
  _parentBusy = false,
): ChildrenState {
  const def = useMemo(() => (read ? queries.children(read, id) : null), [read, id]);
  const q = useServiceQuery(def);
  const refresh = q.refresh;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (def) void refresh();
  }, [turnKey]); // oxlint-disable-line react-hooks/exhaustive-deps
  return {
    children: q.data ?? NONE,
    error: q.error !== null && q.data === undefined,
    refresh: () => {
      void refresh();
    },
  };
}

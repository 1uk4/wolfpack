"use client";
import { useEffect, useMemo, useRef } from "react";
import type { SubagentSummary } from "@wolfpack/protocol";
import { useQueryClient } from "@tanstack/react-query";
import { useServiceQuery } from "../../../shared/query/hooks";
import { queries } from "../service";
import { mayHaveLiveChild } from "./children";

const NONE: SubagentSummary[] = [];

export interface ChildrenState {
  children: SubagentSummary[];
  /** The last read failed and nothing has loaded yet. */
  error: boolean;
  refresh(): void;
}

/**
 * The children of thread `id`, in the shared cache: `thread.child-updated` and a stream reconnect invalidate it, so nothing polls. `turnKey` (the
 * parent's status) reads once more when the turn ends (`parentBusy` true to false) and, while a child is not settled, on every change.
 */
export function useSubagentChildren(
  read: ((id: string) => Promise<SubagentSummary[]>) | undefined,
  id: string,
  turnKey?: unknown,
  parentBusy = false,
): ChildrenState {
  const def = useMemo(() => (read ? queries.children(read, id) : null), [read, id]);
  const q = useServiceQuery(def);
  const refresh = q.refresh;
  const client = useQueryClient();
  const wasBusy = useRef(parentBusy);
  const first = useRef(true);
  useEffect(() => {
    const ended = wasBusy.current && !parentBusy;
    wasBusy.current = parentBusy;
    if (first.current) {
      first.current = false;
      return;
    }
    if (def && (ended || mayHaveLiveChild(client.getQueryData(def.queryKey))))
      void client.refetchQueries({ queryKey: def.queryKey, exact: true }, { cancelRefetch: false });
  }, [turnKey]); // oxlint-disable-line react-hooks/exhaustive-deps
  return {
    children: q.data ?? NONE,
    error: q.error !== null && q.data === undefined,
    refresh: () => {
      void refresh();
    },
  };
}

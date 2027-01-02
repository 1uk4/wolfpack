"use client";
import { useEffect, useMemo, useRef } from "react";
import type { SubagentSummary } from "@wolfpack/protocol";
import { useQueryClient, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { useServiceQuery } from "../../../shared/query/hooks";
import { dropFirstRead, queries } from "../service";
import { mayHaveLiveChild } from "./children";

const NONE: SubagentSummary[] = [];

const asked = new Set<string>();
/** One read for all consumers of a render. It replaces an older read still on its way, the first one included: that answer may predate the change. */
function readAfresh(client: QueryClient, queryKey: QueryKey): void {
  const key = JSON.stringify(queryKey);
  if (asked.has(key)) return;
  asked.add(key);
  queueMicrotask(async () => {
    asked.delete(key);
    await dropFirstRead(client, queryKey);
    void client.refetchQueries({ queryKey, exact: true });
  });
}

export interface ChildrenState {
  children: SubagentSummary[];
  /** The last read failed and nothing has loaded yet. */
  error: boolean;
  refresh(): void;
}

/**
 * The children of thread `id`, in the shared cache, never polled. Read again on `thread.child-updated`, a stream reconnect, the end of a turn, a new
 * `helperCall` (null: transcript not loaded) and, while a child is not settled, every change of `turnKey` (the parent's status).
 */
export function useSubagentChildren(
  read: ((id: string) => Promise<SubagentSummary[]>) | undefined,
  id: string,
  turnKey?: unknown,
  parentBusy = false,
  helperCall: string | null = null,
): ChildrenState {
  const def = useMemo(() => (read ? queries.children(read, id) : null), [read, id]);
  const q = useServiceQuery(def);
  const refresh = q.refresh;
  const client = useQueryClient();
  const wasBusy = useRef(parentBusy);
  const first = useRef(true);
  const lastCall = useRef(helperCall);
  const lastTurn = useRef(turnKey);
  useEffect(() => {
    const ended = wasBusy.current && !parentBusy;
    const called = lastCall.current !== null && helperCall !== null && lastCall.current !== helperCall;
    const turned = lastTurn.current !== turnKey;
    wasBusy.current = parentBusy;
    lastCall.current = helperCall;
    lastTurn.current = turnKey;
    if (first.current) {
      first.current = false;
      return;
    }
    if (def && (ended || called || (turned && mayHaveLiveChild(client.getQueryData(def.queryKey))))) readAfresh(client, def.queryKey);
  }, [turnKey, helperCall]); // oxlint-disable-line react-hooks/exhaustive-deps
  return {
    children: q.data ?? NONE,
    error: q.error !== null && q.data === undefined,
    refresh: () => {
      void refresh();
    },
  };
}

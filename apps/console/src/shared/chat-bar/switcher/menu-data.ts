"use client";
import { useCallback, useEffect, useMemo } from "react";
import { useRuntime } from "../../app/app";
import { useServiceQuery } from "../../query/hooks";
import { loopList } from "../../query/loops-service";
import { useFrameNeedsYou, useFrameThreadExists } from "../../shell/frame-data";
import { useAttachedThread } from "../attached-thread";
import { useLoopRun } from "../run/loop-run";
import { useNeedsYouItems } from "../needs-you-items";
import { loopOfRunThread } from "../../thread/loop-run";

export interface MenuLoop {
  id: string;
  wolf: string | null;
  title: string;
  working: boolean;
  waiting: boolean;
  queued: boolean;
  threadId?: string;
  lastAt?: string;
}

export interface MenuLoops {
  items: MenuLoop[];
  timezone: string;
  failed: boolean;
  retry: () => void;
  currentId: string | undefined;
  latest: (loop: MenuLoop) => Promise<string | null>;
}

function useMenuLoops(open: boolean): MenuLoops {
  const api = useRuntime().client.api;
  const { data, error, refresh } = useServiceQuery(loopList(api));
  const { load } = useFrameNeedsYou();
  const threadExists = useFrameThreadExists();
  const attachedRun = useLoopRun(useAttachedThread()?.attached?.threadId).thread;
  useEffect(() => {
    if (open) void refresh();
  }, [open, refresh]);
  const items = useMemo(() => {
    const loops = data?.items ?? [];
    const asks = load.status === "ready" ? load.data.items : [];
    const waiting = new Set(
      asks.flatMap((i) => {
        const id = i.kind === "loop" ? i.workId : i.kind === "card" && i.threadId ? loopOfRunThread(i.threadId, loops) : undefined;
        return id ? [id] : [];
      }),
    );
    return loops.map((l): MenuLoop => {
      const running = l.current?.status === "running";
      return {
        id: l.id,
        wolf: l.wolf,
        title: l.title,
        working: running,
        waiting: waiting.has(l.id),
        queued: l.current?.status === "waiting",
        ...(running && l.current?.threadId ? { threadId: l.current.threadId } : {}),
        ...(l.loop.lastRun ? { lastAt: l.loop.lastRun.at } : {}),
      };
    });
  }, [data, load]);
  const latest = useCallback(
    async (loop: MenuLoop) => {
      if (loop.threadId) return loop.threadId;
      const runs = await api.work.listLoopRuns({ path: { id: loop.id }, query: { limit: 5 } });
      const id = runs.items.find((r) => r.threadId)?.threadId;
      return id && (await threadExists(id)) ? id : null;
    },
    [api, threadExists],
  );
  return {
    items,
    timezone: data?.timezone ?? "UTC",
    failed: !data && !!error && error.status !== 404,
    retry: () => void refresh(),
    currentId: attachedRun?.boundWorkItem,
    latest,
  };
}

export function useMenuData(open: boolean): { items: ReturnType<typeof useNeedsYouItems>; loops: MenuLoops } {
  return { items: useNeedsYouItems(open), loops: useMenuLoops(open) };
}

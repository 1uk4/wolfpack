"use client";
import { useEffect } from "react";
import { useRuntime } from "../app/app";
import { loadOf, useServiceMutation, useServiceQuery, type Load } from "./hooks";
import { demoAskApi, isDemoAsk, surfaceDemoAskIds } from "../tool-ask/demo";
import { toolAskMutations, toolAskQueries, type ToolAskApi } from "./tool-asks-service";

const POLL_MS = 5000;

const useApi = (id: string): ToolAskApi => {
  const real = useRuntime().client.api.work;
  return isDemoAsk(id) ? demoAskApi : real;
};

export function useToolAsk(id: string) {
  const q = useServiceQuery(toolAskQueries.one(useApi(id), id));
  const underway = q.data?.state === "approved" || q.data?.state === "sending";
  const refresh = q.refresh;
  useEffect(() => {
    if (!underway) return;
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [underway, refresh]);
  return q;
}

export function useToolAskDecision(id: string) {
  return useServiceMutation(toolAskMutations.decide(useApi(id)));
}

export function usePendingToolAsks(): { ids: string[]; load: Load<string[]>; retry: () => Promise<void> } {
  const q = useServiceQuery(toolAskQueries.pending(useRuntime().client.api.work));
  return { ids: [...(q.data ?? []), ...surfaceDemoAskIds()], load: loadOf(q), retry: q.refresh };
}

"use client";
// Usage's hooks: the only thing the Usage view calls for data. Everything comes in as arguments.
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { useRuntime } from "../../shared/app/app";
import { useServiceQuery } from "../../shared/query/hooks";
import type { Period } from "./model";
import { keys, queries } from "./service";

export function useUsageDays() {
  return useServiceQuery(queries.stats(useRuntime().client.api, "day"));
}

/** A period's usage grouped by `by`; projects are not read for all time. */
export function useUsageStats(by: "wolf" | "step" | "model" | "project", period: Period, since: string | undefined) {
  const def = queries.stats(useRuntime().client.api, by, since);
  return useServiceQuery(by === "project" && period === "all" ? null : def);
}

export function usePlanLimits() {
  return useServiceQuery(queries.limits(useRuntime().client.api));
}

export function useUsageWolves() {
  return useServiceQuery(queries.wolves(useRuntime().client.api));
}

export function useRefreshUsage(): () => void {
  const client = useQueryClient();
  return useCallback(() => void client.invalidateQueries({ queryKey: keys.all }), [client]);
}

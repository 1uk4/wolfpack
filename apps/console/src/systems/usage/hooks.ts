"use client";
// Usage's hooks: the only thing the Usage view calls for data. Everything comes in as arguments.
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRuntime } from "../../shared/app/app";
import { useServiceQuery } from "../../shared/query/hooks";
import type { Period, Unit } from "./model";
import { keys, queries } from "./service";

const UNIT_KEY = "wolfpack:usage-unit";

export function useUnit(): [Unit, (unit: Unit) => void] {
  const [unit, setUnit] = useState<Unit>(() => {
    try {
      return window.localStorage.getItem(UNIT_KEY) === "tokens" ? "tokens" : "cost";
    } catch {
      return "cost";
    }
  });
  const pick = useCallback((next: Unit) => {
    setUnit(next);
    try {
      window.localStorage.setItem(UNIT_KEY, next);
    } catch {}
  }, []);
  return [unit, pick];
}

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

/**
 * The page's one moment: it moves on `touch()`, when the tab becomes visible again, and when one of `answeredAt` (query answers) is newer.
 */
export function useUsageClock(...answeredAt: (string | null)[]): { now: Date; touch: () => void } {
  const [seen, setSeen] = useState(() => Date.now());
  const touch = useCallback(() => setSeen(Date.now()), []);
  useEffect(() => {
    const shown = () => void (document.visibilityState === "hidden" || touch());
    document.addEventListener("visibilitychange", shown);
    return () => document.removeEventListener("visibilitychange", shown);
  }, [touch]);
  return { now: new Date(Math.max(seen, ...answeredAt.map((t) => (t ? Date.parse(t) : 0)))), touch };
}

/** Calls `refresh` when the UTC day of `now` changes, so the daily totals never lag behind the sections. */
export function useNewDayRefresh(now: Date, refresh: () => void): void {
  const day = now.toISOString().slice(0, 10);
  const read = useRef(day);
  useEffect(() => {
    if (read.current === day) return;
    read.current = day;
    refresh();
  }, [day, refresh]);
}

// Usage's filter types and the clean-up of filter values. The SDK calls live in ../service.ts (decision 0105).
import type { UsageFilterQuery, UsageStats } from "@wolfpack/client";

export type UsageBy = UsageStats["by"];
export type UsageFilters = UsageFilterQuery;

/** Drops empty filter values so they never reach the query string. */
export function cleanFilters(f: UsageFilters): UsageFilters {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(f)) if (typeof v === "string" && v.trim() !== "") out[k] = v.trim();
  return out as UsageFilters;
}

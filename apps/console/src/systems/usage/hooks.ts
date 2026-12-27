"use client";
// Usage's hooks: the only thing the Usage view calls for data. Filters and grouping come in as arguments.
import type { UsageStats } from "@wolfpack/client";
import { useRuntime } from "../../shared/app/app";
import { useServiceQuery, type QueryShape } from "../../shared/query/hooks";
import type { UsageBy, UsageFilters } from "./api";
import type { UsagePickOptions } from "./model";
import { queries } from "./service";

/** The usage of the filtered calls, grouped by `by`. */
export function useUsageStats(by: UsageBy, filters: UsageFilters): QueryShape<UsageStats> {
  return useServiceQuery(queries.stats(useRuntime().client.api, by, filters));
}

/** Names for the pickers (empty lists until loaded or when a list fails). */
export function useUsageOptions(): QueryShape<UsagePickOptions> {
  return useServiceQuery(queries.options(useRuntime().client.api));
}

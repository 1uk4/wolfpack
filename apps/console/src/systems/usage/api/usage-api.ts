// Usage reads through the SDK: GET /v1/usage (paged) and GET /v1/usage/stats?by=. No /api route, no console server.
import type { UsageFilterQuery, UsageStats, V1Api } from "@wolfpack/client";

export type UsageBy = UsageStats["by"];
export type UsageFilters = UsageFilterQuery;
/** The slice of the SDK client (runtime.client.api) this system uses. */
export type UsageApi = Pick<V1Api, "usage">;

/** Drops empty filter values so they never reach the query string. */
export function cleanFilters(f: UsageFilters): UsageFilters {
	const out: Record<string, string> = {};
	for (const [k, v] of Object.entries(f)) if (typeof v === "string" && v.trim() !== "") out[k] = v.trim();
	return out as UsageFilters;
}

export function fetchUsageStats(api: UsageApi, by: UsageBy, filters: UsageFilters): Promise<UsageStats> {
	return api.usage.stats({ query: { ...cleanFilters(filters), by } });
}

export function fetchUsagePage(api: UsageApi, filters: UsageFilters, cursor?: string, limit = 100) {
	return api.usage.list({ query: { ...cleanFilters(filters), limit, ...(cursor ? { cursor } : {}) } });
}

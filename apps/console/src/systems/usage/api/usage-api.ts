// Usage reads through the SDK: GET /v1/usage (paged) and GET /v1/usage/stats?by=. No /api route, no console server.

export type UsageBy = "wolf" | "machine" | "workspace" | "step" | "item" | "model" | "day";
export const USAGE_BYS: readonly UsageBy[] = ["wolf", "machine", "workspace", "step", "item", "model", "day"];

export interface UsageFilters {
	since?: string;
	until?: string;
	wolf?: string;
	machine?: string;
	workspace?: string;
	item?: string;
	step?: string;
}

export interface UsageMeasures {
	calls: number;
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	apiUsd: number;
	notionalUsd: number;
	otherUsd: number;
	unpriced: number;
}
export interface UsageStatsResult {
	by: string;
	groups: ({ key: string } & UsageMeasures)[];
	total: UsageMeasures;
}
export interface UsageRowResult extends UsageMeasures {
	day: string;
	machine: string;
	wolf: string;
	workspace?: string;
	step: string;
	item?: string;
	model?: string;
}

/** The slice of the SDK client (runtime.client.api) this system uses. */
export interface UsageSdk {
	usage: {
		list(args: { query?: { limit?: number; cursor?: string } & UsageFilters }): Promise<{ items: UsageRowResult[]; nextCursor?: string | null }>;
		stats(args: { query: UsageFilters & { by: UsageBy } }): Promise<UsageStatsResult>;
	};
}

/** Drops empty filter values so they never reach the query string. */
export function cleanFilters(f: UsageFilters): UsageFilters {
	const out: Record<string, string> = {};
	for (const [k, v] of Object.entries(f)) if (typeof v === "string" && v.trim() !== "") out[k] = v.trim();
	return out as UsageFilters;
}

export function fetchUsageStats(api: UsageSdk, by: UsageBy, filters: UsageFilters): Promise<UsageStatsResult> {
	return api.usage.stats({ query: { ...cleanFilters(filters), by } });
}

export function fetchUsagePage(api: UsageSdk, filters: UsageFilters, cursor?: string, limit = 100) {
	return api.usage.list({ query: { ...cleanFilters(filters), limit, ...(cursor ? { cursor } : {}) } });
}

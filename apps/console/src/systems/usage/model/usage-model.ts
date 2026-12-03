// Pure grouping and totals over a /v1/usage/stats answer. The hub names rows with no workspace, item or model "(none)"; they stay as is.
import type { UsageStats } from "@wolfpack/client";

export interface UsageLine {
	key: string;
	calls: number;
	tokens: number;
	costUsd: number;
	unpriced: number;
	/** Share of the total cost, 0..1 (0 when the total is 0). */
	share: number;
}

const cost = (m: { apiUsd: number; notionalUsd: number; otherUsd: number }) => m.apiUsd + m.notionalUsd + m.otherUsd;
const tokens = (m: { input: number; output: number; cacheRead: number; cacheWrite: number }) => m.input + m.output + m.cacheRead + m.cacheWrite;
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** One line per group, most expensive first (day: oldest first), with the total. */
export function summarize(stats: UsageStats): { lines: UsageLine[]; total: Omit<UsageLine, "key" | "share"> } {
	const totalCost = cost(stats.total);
	const lines = stats.groups.map((g) => ({
		key: g.key,
		calls: g.calls,
		tokens: tokens(g),
		costUsd: cost(g),
		unpriced: g.unpriced,
		share: totalCost > 0 ? cost(g) / totalCost : 0,
	}));
	if (stats.by === "day") lines.sort((a, b) => cmp(a.key, b.key));
	else lines.sort((a, b) => b.costUsd - a.costUsd || cmp(a.key, b.key));
	return { lines, total: { calls: stats.total.calls, tokens: tokens(stats.total), costUsd: totalCost, unpriced: stats.total.unpriced } };
}

/** Hands out load tickets; only the newest is current, so a slow older load cannot overwrite a newer one. */
export function createLatest() {
	let n = 0;
	return { next: () => ++n, isCurrent: (ticket: number) => ticket === n };
}

export const formatUsd = (n: number) => `$${n.toFixed(n >= 100 ? 0 : 2)}`;
export const formatCount = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n));

"use client";
import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useRuntime } from "../../../shared/app/app";
import { fetchUsageStats, USAGE_BYS, type UsageBy, type UsageFilters, type UsageSdk, type UsageStatsResult } from "../api/usage-api";
import { formatCount, formatUsd, summarize } from "../model/usage-model";
import { DayChart } from "./day-chart";

const FILTERS = ["since", "until", "wolf", "machine", "workspace", "item", "step"] as const;
const field = "min-h-11 rounded border border-neutral-300 bg-white px-2 text-sm dark:border-neutral-700 dark:bg-neutral-900";

export function UsageView() {
	const { client } = useRuntime();
	const api = client.api as unknown as UsageSdk;
	const [by, setBy] = useState<UsageBy>("wolf");
	const [filters, setFilters] = useState<UsageFilters>({});
	const [stats, setStats] = useState<UsageStatsResult | null>(null);
	const [days, setDays] = useState<UsageStatsResult | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [loading, setLoading] = useState(true);

	const load = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const [s, d] = await Promise.all([fetchUsageStats(api, by, filters), fetchUsageStats(api, "day", filters)]);
			setStats(s);
			setDays(d);
		} catch (e) {
			setError(e instanceof Error ? e.message : "Could not load usage");
		} finally {
			setLoading(false);
		}
	}, [api, by, filters]);
	useEffect(() => { void load(); }, [load]);

	const view = stats ? summarize(stats) : null;
	return (
		<section className="flex flex-col gap-4 p-4">
			<header className="flex items-center justify-between">
				<h1 className="text-lg font-medium">Usage</h1>
				<button type="button" aria-label="Refresh" onClick={() => void load()} className="flex min-h-11 min-w-11 items-center justify-center rounded">
					<RefreshCw className="size-4" />
				</button>
			</header>
			<div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
				{FILTERS.map((k) => (
					<input
						key={k}
						className={field}
						aria-label={k}
						placeholder={k}
						type={k === "since" || k === "until" ? "date" : "text"}
						value={filters[k] ?? ""}
						onChange={(e) => setFilters((f) => ({ ...f, [k]: e.target.value }))}
					/>
				))}
				<select className={field} aria-label="Group by" value={by} onChange={(e) => setBy(e.target.value as UsageBy)}>
					{USAGE_BYS.map((b) => <option key={b} value={b}>By {b}</option>)}
				</select>
			</div>
			{error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
			{loading && !stats && <p className="text-sm text-neutral-500">Loading…</p>}
			{days && <DayChart stats={days} />}
			{view && view.lines.length === 0 && !loading && <p className="text-sm text-neutral-500">No usage for these filters.</p>}
			{view && view.lines.length > 0 && (
				<div className="overflow-x-auto">
					<table className="w-full text-sm">
						<thead>
							<tr className="text-left text-neutral-500">
								<th className="py-2 pr-3 font-normal">{by}</th>
								<th className="py-2 pr-3 text-right font-normal">Calls</th>
								<th className="py-2 pr-3 text-right font-normal">Tokens</th>
								<th className="py-2 pr-3 text-right font-normal">Cost</th>
								<th className="py-2 text-right font-normal">Unpriced</th>
							</tr>
						</thead>
						<tbody>
							{view.lines.map((l) => (
								<tr key={l.key} className="border-t border-neutral-200 dark:border-neutral-800">
									<td className="py-2 pr-3">{l.key}</td>
									<td className="py-2 pr-3 text-right tabular-nums">{l.calls}</td>
									<td className="py-2 pr-3 text-right tabular-nums">{formatCount(l.tokens)}</td>
									<td className="py-2 pr-3 text-right tabular-nums">{formatUsd(l.costUsd)}</td>
									<td className="py-2 text-right tabular-nums">{l.unpriced}</td>
								</tr>
							))}
						</tbody>
						<tfoot>
							<tr className="border-t border-neutral-400 font-medium dark:border-neutral-600">
								<td className="py-2 pr-3">Total</td>
								<td className="py-2 pr-3 text-right tabular-nums">{view.total.calls}</td>
								<td className="py-2 pr-3 text-right tabular-nums">{formatCount(view.total.tokens)}</td>
								<td className="py-2 pr-3 text-right tabular-nums">{formatUsd(view.total.costUsd)}</td>
								<td className="py-2 text-right tabular-nums">{view.total.unpriced}</td>
							</tr>
						</tfoot>
					</table>
				</div>
			)}
		</section>
	);
}

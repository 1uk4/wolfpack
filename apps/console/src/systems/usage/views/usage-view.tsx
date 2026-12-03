"use client";
import type { UsageStats } from "@wolfpack/client";
import { USAGE_GROUP_BYS, USAGE_STEPS } from "@wolfpack/protocol";
import { Loader2, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRuntime } from "../../../shared/app/app";
import { fetchUsageStats, type UsageBy, type UsageFilters } from "../api/usage-api";
import { createLatest, formatCount, formatUsd, summarize } from "../model/usage-model";
import { DayChart } from "./day-chart";

const TEXT_FILTERS = ["wolf", "machine", "workspace", "item"] as const;
const DEBOUNCE_MS = 400;
const field = "min-h-11 rounded border border-neutral-300 bg-white px-2 text-sm dark:border-neutral-700 dark:bg-neutral-900";
const label = "flex flex-col gap-1 text-xs text-neutral-500";
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function UsageView() {
	const { client } = useRuntime();
	const api = client.api;
	const [by, setBy] = useState<UsageBy>("wolf");
	const [draft, setDraft] = useState<UsageFilters>({});
	const [filters, setFilters] = useState<UsageFilters>({});
	const [stats, setStats] = useState<UsageStats | null>(null);
	const [days, setDays] = useState<UsageStats | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [loading, setLoading] = useState(true);
	const latest = useRef(createLatest());

	// Typing waits for a pause before it reaches the hub.
	useEffect(() => {
		const t = setTimeout(() => setFilters(draft), DEBOUNCE_MS);
		return () => clearTimeout(t);
	}, [draft]);

	const load = useCallback(async () => {
		const ticket = latest.current.next();
		setLoading(true);
		setError(null);
		try {
			const [s, d] = await Promise.all([fetchUsageStats(api, by, filters), fetchUsageStats(api, "day", filters)]);
			if (!latest.current.isCurrent(ticket)) return;
			setStats(s);
			setDays(d);
		} catch (e) {
			if (!latest.current.isCurrent(ticket)) return;
			setStats(null);
			setDays(null);
			setError(e instanceof Error ? e.message : "Could not load usage");
		} finally {
			if (latest.current.isCurrent(ticket)) setLoading(false);
		}
	}, [api, by, filters]);
	useEffect(() => { void load(); }, [load]);

	const set = (k: keyof UsageFilters, v: string) => setDraft((f) => ({ ...f, [k]: v }));
	const view = stats ? summarize(stats) : null;
	return (
		<section className="flex flex-col gap-4 p-4">
			<header className="flex items-center justify-between">
				<h1 className="text-lg font-medium">Usage</h1>
				<button type="button" aria-label="Refresh" disabled={loading} onClick={() => void load()} className="flex min-h-11 min-w-11 items-center justify-center rounded disabled:opacity-50">
					{loading ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
				</button>
			</header>
			<div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
				{(["since", "until"] as const).map((k) => (
					<label key={k} className={label}>
						{cap(k)}
						<input className={field} type="date" value={draft[k] ?? ""} onChange={(e) => set(k, e.target.value)} />
					</label>
				))}
				{TEXT_FILTERS.map((k) => (
					<label key={k} className={label}>
						{cap(k)}
						<input className={field} type="text" value={draft[k] ?? ""} onChange={(e) => set(k, e.target.value)} />
					</label>
				))}
				<label className={label}>
					Step
					<select
						className={field}
						value={draft.step ?? ""}
						onChange={(e) => {
							set("step", e.target.value);
							setFilters((f) => ({ ...f, step: e.target.value }));
						}}
					>
						<option value="">Any</option>
						{USAGE_STEPS.map((x) => <option key={x} value={x}>{x}</option>)}
					</select>
				</label>
				<label className={label}>
					Group by
					<select className={field} value={by} onChange={(e) => setBy(e.target.value as UsageBy)}>
						{USAGE_GROUP_BYS.map((b) => <option key={b} value={b}>By {b}</option>)}
					</select>
				</label>
			</div>
			{error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
			{loading && <p className="text-sm text-neutral-500">Loading…</p>}
			{days && <DayChart stats={days} />}
			{view && view.lines.length === 0 && !loading && <p className="text-sm text-neutral-500">No usage for these filters.</p>}
			{view && view.lines.length > 0 && (
				<div className="overflow-x-auto">
					<table className="w-full text-sm">
						<thead>
							<tr className="text-left text-neutral-500">
								<th className="py-2 pr-3 font-normal">{cap(by)}</th>
								<th className="py-2 pr-3 text-right font-normal">Calls</th>
								<th className="py-2 pr-3 text-right font-normal">Tokens</th>
								<th className="py-2 pr-3 text-right font-normal">Cost</th>
								<th className="py-2 text-right font-normal" title="Calls with no known price. They are not in the cost totals.">Unpriced</th>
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

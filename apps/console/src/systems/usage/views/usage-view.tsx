"use client";
import type { UsageStats } from "@wolfpack/client";
import { USAGE_GROUP_BYS, USAGE_STEPS } from "@wolfpack/protocol";
import { Loader2, RefreshCw, SlidersHorizontal, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRuntime } from "../../../shared/app/app";
import { fetchUsageStats, type UsageBy, type UsageFilters } from "../api/usage-api";
import { activeChips, createLatest, formatCount, formatUsd, summarize } from "../model/usage-model";
import { DayChart } from "./day-chart";

type PickKey = "wolf" | "machine" | "workspace";
const DEBOUNCE_MS = 400;
const field = "min-h-11 rounded border border-neutral-300 bg-white px-2 text-sm dark:border-neutral-700 dark:bg-neutral-900";
const label = "flex flex-col gap-1 text-xs text-neutral-500";
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const nameOf = (r: Record<string, unknown>) => (typeof r.name === "string" ? r.name : typeof r.id === "string" ? r.id : "");
const sorted = (xs: string[]) => [...new Set(xs.filter(Boolean))].sort();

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
	const [open, setOpen] = useState(false);
	const [options, setOptions] = useState<Record<PickKey, string[]>>({ wolf: [], machine: [], workspace: [] });
	const latest = useRef(createLatest());

	// Names for the Wolf, Machine and Workspace pickers, loaded once. A list that fails leaves that field as free text.
	useEffect(() => {
		let live = true;
		void Promise.allSettled([api.wolves.list({ query: { limit: 200 } }), api.machines.list(), api.workspaces.list({ query: { limit: 200 } })]).then(([w, m, ws]) => {
			if (!live) return;
			setOptions({
				wolf: w.status === "fulfilled" ? sorted(w.value.items.map((x) => x.name ?? x.id)) : [],
				machine: m.status === "fulfilled" ? sorted(m.value.machines.map(nameOf)) : [],
				workspace: ws.status === "fulfilled" ? sorted(ws.value.items.map((x) => x.name)) : [],
			});
		});
		return () => { live = false; };
	}, [api]);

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
	// Selects and chip removal apply at once; typed fields wait for the debounce.
	const setNow = (k: keyof UsageFilters, v: string) => {
		set(k, v);
		setFilters((f) => ({ ...f, [k]: v }));
	};
	const view = stats ? summarize(stats) : null;
	const chips = activeChips(filters);
	const picker = (k: PickKey, example: string) => {
		const opts = options[k];
		const cur = draft[k] ?? "";
		return (
			<label key={k} className={label}>
				{cap(k)}
				{opts.length > 0 ? (
					<select className={field} value={cur} onChange={(e) => setNow(k, e.target.value)}>
						<option value="">Any</option>
						{cur && !opts.includes(cur) && <option value={cur}>{cur}</option>}
						{opts.map((x) => <option key={x} value={x}>{x}</option>)}
					</select>
				) : (
					<input className={field} type="text" placeholder={`e.g. ${example}`} value={cur} onChange={(e) => set(k, e.target.value)} />
				)}
			</label>
		);
	};
	return (
		<section className="flex flex-col gap-4 p-4">
			<header className="flex items-center justify-between gap-2">
				<h1 className="text-lg font-medium">Usage</h1>
				<div className="flex items-center">
					<button type="button" onClick={() => setOpen(true)} className="flex min-h-11 items-center gap-2 rounded px-3 text-sm md:hidden">
						<SlidersHorizontal className="size-4" />
						Filters
					</button>
					<button type="button" aria-label="Refresh" disabled={loading} onClick={() => void load()} className="flex min-h-11 min-w-11 items-center justify-center rounded disabled:opacity-50">
						{loading ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
					</button>
				</div>
			</header>
			{chips.length > 0 && (
				<ul className="flex flex-wrap gap-2" aria-label="Active filters">
					{chips.map((c) => (
						<li key={c.key}>
							<button type="button" aria-label={`Remove filter ${c.text}`} onClick={() => setNow(c.key, "")} className="flex min-h-11 items-center gap-2 rounded-full border border-neutral-300 px-3 text-sm dark:border-neutral-700">
								{c.text}
								<X className="size-4" />
							</button>
						</li>
					))}
				</ul>
			)}
			{open && <div aria-hidden="true" className="fixed inset-0 z-40 bg-black/40 md:hidden" onClick={() => setOpen(false)} />}
			{/* Phone: a bottom sheet over the nav, closed by default so the data comes first. md and up: the same fields inline. */}
			<div
				role={open ? "dialog" : undefined}
				aria-modal={open ? true : undefined}
				aria-label="Filters"
				style={open ? { paddingBottom: "max(1rem, var(--safe-bottom))" } : undefined}
				className={`${open ? "fixed inset-x-0 bottom-0 z-50 max-h-[85vh] overflow-y-auto rounded-t-lg border-t border-neutral-500/20 bg-white p-4 dark:bg-neutral-900" : "hidden"} grid-cols-2 content-start gap-2 md:static md:z-auto md:grid md:max-h-none md:grid-cols-4 md:overflow-visible md:rounded-none md:border-0 md:bg-transparent md:p-0 dark:md:bg-transparent ${open ? "grid" : ""}`}
			>
				{(["since", "until"] as const).map((k) => (
					<label key={k} className={label}>
						{cap(k)}
						<input className={field} type="date" value={draft[k] ?? ""} onChange={(e) => set(k, e.target.value)} />
					</label>
				))}
				{picker("wolf", "scout")}
				{picker("machine", "mac")}
				{picker("workspace", "wolfpack")}
				<label className={label}>
					Item
					<input className={field} type="text" placeholder="e.g. work-wolfpack-abc1234" value={draft.item ?? ""} onChange={(e) => set("item", e.target.value)} />
				</label>
				<label className={label}>
					Step
					<select className={field} value={draft.step ?? ""} onChange={(e) => setNow("step", e.target.value)}>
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
				<button type="button" onClick={() => setOpen(false)} className="col-span-2 min-h-11 rounded bg-neutral-900 text-sm text-white md:hidden dark:bg-neutral-100 dark:text-neutral-900">
					Show results
				</button>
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

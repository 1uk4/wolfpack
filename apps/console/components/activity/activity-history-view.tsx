"use client";

/**
 * The Activity page's list and filters (work-wolfpack-vIPcNeB). Presentational: the container (activity-history.tsx) owns the URL and the
 * fetching. Rows wrap on a phone; every control is a 44px target. A row's target links back to its graph node where the map has one.
 */
import Link from "next/link";
import { useState } from "react";
import { ChevronDown, Search } from "lucide-react";
import type { ActivityHistoryRowWire } from "@wolfpack/protocol";
import { graphHrefForTarget, relativeTime } from "@/src/core";
import { Empty, ErrorState, Loading } from "@/components/states/states";

export type HistoryFilters = Record<string, string>;
export interface ActivityHistoryViewProps {
	state: "loading" | "ready" | "error";
	rows: readonly ActivityHistoryRowWire[];
	nextCursor?: string;
	message?: string;
	/** The applied filters (the page's query params; `target` is a graph node id). */
	filters: HistoryFilters;
	/** Apply a new filter set (resets the list). */
	onApply: (filters: HistoryFilters) => void;
	onMore: (cursor: string) => void;
	onRetry: () => void;
	/** A "Load more" fetch is in flight. */
	loadingMore?: boolean;
}

const FIELD = "min-h-11 w-full min-w-0 rounded-lg border bg-background px-3 text-sm text-foreground";
const dayOf = (ms: string | undefined) => (ms && Number.isFinite(Number(ms)) ? new Date(Number(ms)).toISOString().slice(0, 10) : "");

/** "just now", "12m ago", "3h ago", then the date once a day old. The full time stays in the title. */
function agoLabel(ts: number, now = Date.now()): string {
	if (now - ts >= 86_400_000) return new Date(ts).toLocaleDateString();
	const r = relativeTime(now, ts);
	return r === "now" ? "just now" : `${r} ago`;
}

function actorLabel(a: ActivityHistoryRowWire["actor"]): string {
	if (!a) return "";
	return a.wolf ?? a.subagent ?? a.title ?? a.kind;
}

function Row({ row }: { row: ActivityHistoryRowWire }) {
	const href = row.target ? graphHrefForTarget(row.target) : null;
	const label = row.target ? (row.target.title ?? row.target.id) : "";
	return (
		<li data-testid="activity-row" className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b px-1 py-3 text-sm">
			<time dateTime={new Date(row.ts).toISOString()} title={new Date(row.ts).toLocaleString()} className="shrink-0 text-xs text-muted-foreground">
				{agoLabel(row.ts)}
			</time>
			{actorLabel(row.actor) && <span className="font-medium">{actorLabel(row.actor)}</span>}
			<span className="rounded bg-muted px-1.5 py-0.5 text-xs">{row.verb}</span>
			{row.target &&
				(href ? (
					<Link href={href} className="hit-area-row min-w-0 break-words underline underline-offset-2">
						{label}
					</Link>
				) : (
					<span className="min-w-0 break-words">{label}</span>
				))}
			{row.workspace && <span className="text-xs text-muted-foreground">{row.workspace}</span>}
		</li>
	);
}

export function ActivityHistoryView({ state, rows, nextCursor, message, filters, onApply, onMore, onRetry, loadingMore }: ActivityHistoryViewProps) {
	const [open, setOpen] = useState(Object.keys(filters).length > 0);
	function submit(e: React.FormEvent<HTMLFormElement>) {
		e.preventDefault();
		const f = new FormData(e.currentTarget);
		const out: HistoryFilters = {};
		for (const k of ["verb", "actor", "workspace", "target"]) {
			const v = String(f.get(k) ?? "").trim();
			if (v) out[k] = v;
		}
		const since = String(f.get("since") ?? "");
		const until = String(f.get("until") ?? "");
		if (since) out.since = String(Date.parse(since));
		if (until) out.until = String(Date.parse(until) + 86_399_999); // through the end of that UTC day
		onApply(out);
	}
	return (
		<div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 py-4" data-testid="activity-history">
			<div className="flex items-center justify-between gap-2 max-md:pl-12">
				<h1 className="text-base font-semibold">Activity</h1>
				<button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-3 text-sm">
					Filters
					<ChevronDown className={`size-4 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
				</button>
			</div>
			{open && (
				<form key={JSON.stringify(filters)} onSubmit={submit} className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-testid="activity-filters">
					<label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
						Verb
						<input name="verb" defaultValue={filters.verb} placeholder="shipped" aria-label="Verb" className={FIELD} />
					</label>
					<label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
						Actor
						<input name="actor" defaultValue={filters.actor} placeholder="ranger" aria-label="Actor" className={FIELD} />
					</label>
					<label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
						Workspace
						<input name="workspace" defaultValue={filters.workspace} placeholder="acme" aria-label="Workspace" className={FIELD} />
					</label>
					<label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
						Target
						<input name="target" defaultValue={filters.target} placeholder="work-demo-Abc1234, thread:t9, ent:abc" aria-label="Target" className={FIELD} />
					</label>
					<label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
						Since
						<input type="date" name="since" defaultValue={dayOf(filters.since)} className={FIELD} />
					</label>
					<label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
						Until
						<input type="date" name="until" defaultValue={dayOf(filters.until)} className={FIELD} />
					</label>
					<button type="submit" className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border bg-accent px-3 text-sm font-medium sm:col-span-2">
						<Search className="size-4" aria-hidden />
						Apply
					</button>
				</form>
			)}
			{state === "loading" && <Loading size="sm">Loading activity…</Loading>}
			{state === "error" && (
				<ErrorState size="sm" onRetry={onRetry}>
					{message ?? "Could not load activity."}
				</ErrorState>
			)}
			{state === "ready" && rows.length === 0 && <Empty size="sm">No activity matches these filters.</Empty>}
			{rows.length > 0 && (
				<ul className="flex flex-col" data-testid="activity-list">
					{rows.map((r) => (
						<Row key={`${r.source}:${r.id}`} row={r} />
					))}
				</ul>
			)}
			{state === "ready" && nextCursor && (
				<button type="button" data-testid="activity-more" disabled={loadingMore} onClick={() => onMore(nextCursor)} className="inline-flex min-h-11 items-center justify-center rounded-lg border px-3 text-sm font-medium disabled:opacity-40">
					{loadingMore ? "Loading…" : "Load more"}
				</button>
			)}
		</div>
	);
}

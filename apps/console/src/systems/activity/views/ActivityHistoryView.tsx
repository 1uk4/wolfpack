"use client";

/**
 * The Activity page's list and filters (work-wolfpack-vIPcNeB, ported). Presentational: ActivityPage owns the URL and the fetching. Rows wrap
 * on a phone; every control is a 44px target. A row's target links to its graph node where the map has one.
 */
import { useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Search } from "lucide-react";
import type { HistoryRow } from "../model/history-state";
import { dayEndMs, graphNodeIdForTarget } from "../model/history-query";
import { relativeTime } from "../../../shared/activity-feed/feed";
import { setKbHover } from "../../../shared/kb-hover";
import { usePanelToolbar } from "../../../shared/panel-toolbar";
import { useHasPaneHeader } from "../../../shared/panes/pane-header";
import { EmptyState, ErrorState, LoadingState } from "../../../shared/ui/states";

export type HistoryFilters = Record<string, string>;
export interface ActivityHistoryViewProps {
	status: "loading" | "ready" | "error";
	rows: readonly HistoryRow[];
	nextCursor?: string;
	/** A wolf in scope: the Actor field shows it, locked. */
	actorLocked?: string;
	/** Rows are filtered client side (a feature in scope): a page can come up empty while more exist. */
	scoped?: boolean;
	/** The feature's child list hit its page cap: the filter may miss rows. */
	childrenTruncated?: boolean;
	message?: string;
	/** The applied filters (the page's query params; `target` is a graph node id). */
	filters: HistoryFilters;
	onApply: (filters: HistoryFilters) => void;
	onMore: (cursor: string) => void;
	onRetry: () => void;
	loadingMore?: boolean;
	/** The last Load more failed: shown under the rows with its own Retry on the same cursor. */
	moreError?: string;
	/** The graph's `links.focus`, passed in by the page (a system may not import another). */
	graphHref: (nodeId: string) => string;
	/** Docked beside the graph: a node link focuses it there instead of navigating. */
	onFocusNode?: (nodeId: string) => void;
}

const FIELD = "min-h-11 w-full min-w-0 rounded-lg border border-border bg-background px-3 text-sm text-foreground";
const dayOf = (ms: string | undefined) => (ms && Number.isFinite(Number(ms)) ? new Date(Number(ms)).toISOString().slice(0, 10) : "");

/** "just now", "12m ago", "3h ago", then the date once a day old. The full time stays in the title. */
function agoLabel(ts: number, now = Date.now()): string {
	if (now - ts >= 86_400_000) return new Date(ts).toLocaleDateString();
	const r = relativeTime(now, ts);
	return r === "now" ? "just now" : `${r} ago`;
}

function actorLabel(a: HistoryRow["actor"]): string {
	if (!a) return "";
	return a.wolf ?? a.subagent ?? a.title ?? a.kind;
}

function Row({ row, graphHref, onFocusNode }: { row: HistoryRow; graphHref: (nodeId: string) => string; onFocusNode?: (nodeId: string) => void }) {
	const node = row.target ? graphNodeIdForTarget(row.target) : null;
	const label = row.target ? (row.target.title ?? row.target.id) : "";
	// The graph rings the wolf and target this row names while it is hovered or focused.
	const enter = () => setKbHover({ wolf: row.actor?.wolf, target: row.target ? { kind: row.target.kind, id: row.target.id } : undefined });
	const leave = () => setKbHover(null);
	return (
		<li data-testid="activity-row" onMouseEnter={enter} onMouseLeave={leave} onFocus={enter} onBlur={leave} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-border px-1 py-3 text-sm">
			<time dateTime={new Date(row.ts).toISOString()} title={new Date(row.ts).toLocaleString()} className="shrink-0 text-xs text-muted-foreground">
				{agoLabel(row.ts)}
			</time>
			{actorLabel(row.actor) && <span className="font-medium">{actorLabel(row.actor)}</span>}
			<span className="rounded bg-muted px-1.5 py-0.5 text-xs">{row.verb}</span>
			{row.target &&
				(node ? (
					<a href={graphHref(node)} onClick={onFocusNode ? (e) => { e.preventDefault(); onFocusNode(node); } : undefined} className="hit-area-row min-w-0 break-words underline underline-offset-2">
						{label}
					</a>
				) : (
					<span className="min-w-0 break-words">{label}</span>
				))}
			{row.workspace && <span className="text-xs text-muted-foreground">{row.workspace}</span>}
		</li>
	);
}

export function ActivityHistoryView({ status, rows, nextCursor, actorLocked, scoped, childrenTruncated, message, filters, onApply, onMore, onRetry, loadingMore, moreError, graphHref, onFocusNode }: ActivityHistoryViewProps) {
	// Collapsed until the owner opens it: a scope or applied filters show as a count on the button, never as an open form that fills a phone sheet.
	const [open, setOpen] = useState(false);
	const toolbar = usePanelToolbar();
	const active = Object.keys(filters).filter((k) => !(actorLocked && k === "actor")).length; // the locked actor is the scope, not a filter
	// In a pane the title lives in the pane header; outside one the view draws it.
	const inPane = useHasPaneHeader();
	function submit(e: FormEvent<HTMLFormElement>) {
		e.preventDefault();
		const form = e.currentTarget;
		const get = (k: string): string => (form.querySelector<HTMLInputElement>(`[name="${k}"]`)?.value ?? "");
		const out: HistoryFilters = {};
		for (const k of actorLocked ? ["verb", "workspace", "target"] : ["verb", "actor", "workspace", "target"]) {
			const v = get(k).trim();
			if (v) out[k] = v;
		}
		const since = get("since");
		const until = get("until");
		if (since && Number.isFinite(Date.parse(since))) out.since = String(Date.parse(since));
		const end = until ? dayEndMs(until) : null;
		if (end !== null) out.until = String(end); // through the end of that UTC day
		onApply(out);
	}
	const filtersButton = (
		<button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg border border-border px-3 text-sm outline-none focus-visible:border-ring">
			Filters
			{active > 0 ? <span className="rounded-full bg-foreground/10 px-1.5 text-xs" aria-label={`${active} active`}>{active}</span> : null}
			<ChevronDown className={`size-4 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
		</button>
	);
	return (
		<div className={`mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 py-4${onFocusNode ? " -mx-4 w-auto pt-0" : ""}`} data-testid="activity-history">
			{toolbar ? createPortal(filtersButton, toolbar) : (
				<div className="flex items-center justify-between gap-2 max-md:pl-12">
					{inPane || onFocusNode ? <span /> : <h1 className="text-base font-semibold">Activity</h1>}
					{filtersButton}
				</div>
			)}
			{open && (
				<form key={JSON.stringify(filters)} onSubmit={submit} className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-testid="activity-filters">
					<label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
						Verb
						<input name="verb" defaultValue={filters.verb} placeholder="shipped" className={FIELD} />
					</label>
					<label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
						Actor
						{actorLocked ? <><input name="actor" value={actorLocked} disabled readOnly className={FIELD} /><span className="text-xs">set by scope</span></> : <input name="actor" defaultValue={filters.actor} placeholder="ranger" className={FIELD} />}
					</label>
					<label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
						Workspace
						<input name="workspace" defaultValue={filters.workspace} placeholder="acme" className={FIELD} />
					</label>
					<label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
						Target
						<input name="target" defaultValue={filters.target} placeholder="work-demo-Abc1234, thread:t9, ent:abc" className={FIELD} />
					</label>
					<label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
						Since
						<input type="date" name="since" defaultValue={dayOf(filters.since)} className={FIELD} />
					</label>
					<label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
						Until
						<input type="date" name="until" defaultValue={dayOf(filters.until)} className={FIELD} />
					</label>
					<button type="submit" className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-border bg-accent px-3 text-sm font-medium sm:col-span-2">
						<Search className="size-4" aria-hidden />
						Apply
					</button>
				</form>
			)}
			{status === "loading" && <LoadingState label="Loading activity…" />}
			{status === "error" && <ErrorState message={message ?? "Could not load activity."} onRetry={onRetry} />}
			{status === "ready" && childrenTruncated && <p className="text-xs text-muted-foreground">Showing activity for the first part of this feature's items only.</p>}
			{status === "ready" && rows.length === 0 && scoped && nextCursor && <p className="text-sm text-muted-foreground" data-testid="activity-none-on-page">No matching activity on this page</p>}
			{status === "ready" && rows.length === 0 && !(scoped && nextCursor) && <EmptyState title="No activity matches these filters." />}
			{rows.length > 0 && (
				<ul className="flex flex-col" data-testid="activity-list">
					{rows.map((r) => (
						<Row key={`${r.source}:${r.id}`} row={r} graphHref={graphHref} onFocusNode={onFocusNode} />
					))}
				</ul>
			)}
			{(rows.length > 0 || (scoped && nextCursor)) && nextCursor && moreError && !loadingMore && (
				<div className="flex flex-wrap items-center gap-2 text-sm" data-testid="activity-more-error">
					<span className="text-destructive">Could not load more</span>
					<button type="button" data-testid="activity-more-retry" onClick={() => onMore(nextCursor)} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border border-border px-3 hover:bg-accent">
						Retry
					</button>
				</div>
			)}
			{(rows.length > 0 || (scoped && nextCursor)) && nextCursor && !moreError && (
				<button type="button" data-testid="activity-more" disabled={loadingMore} onClick={() => onMore(nextCursor)} className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border px-3 text-sm font-medium disabled:opacity-40">
					{loadingMore ? "Loading…" : "Load more"}
				</button>
			)}
		</div>
	);
}

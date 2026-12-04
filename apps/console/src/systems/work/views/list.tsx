"use client";
import { useState, type ReactNode } from "react";
import { QueryView } from "../../../shared/query/query-view";
import { goTo } from "../../../shared/shell/route-seam";
import { hashRoute } from "../../../shared/manifest";
import { Chip, Filters, StateBlock } from "../../../shared/ui/page";
import { loadOf, type Load } from "../../../shared/query/hooks";
import { useApprovals, useWorkList, useWorkspaces, type WorkList } from "../api";
import { NO_FILTERS, activeFilters, assigneesOf, buildTree, isDeliverableKind, isRetired, stageLabel, stageTone, KINDS, STAGES, type TreeRow, type WorkFilters, type WorkRow } from "../model";

const SELECT = "min-h-11 rounded-md border border-neutral-500/30 bg-transparent px-2 text-sm";

/** The list: a workspace picker, the filters (behind a "Filters" button on a phone) and the initiative > feature > task tree. */
export function WorkListView({ workspace }: { workspace: string | null }): ReactNode {
	const spaces = useWorkspaces();
	return (
		<QueryView load={loadOf(spaces)} loadingText="Loading workspaces…" onRetry={spaces.refresh}>
			{(options) => {
				const current = options.find((o) => o.id === workspace)?.id ?? options[0]?.id ?? null;
				if (current === null) return <StateBlock kind="empty" text="No workspaces yet." />;
				return <Board workspace={current} options={options} />;
			}}
		</QueryView>
	);
}

function Board({ workspace, options }: { workspace: string; options: { id: string; label: string }[] }): ReactNode {
	const [f, setF] = useState<WorkFilters>(NO_FILTERS);
	const set = (patch: Partial<WorkFilters>): void => setF((x) => ({ ...x, ...patch }));
	const list = useWorkList(workspace, f.showRetired);
	const load = loadOf(list);
	/** Items with a request waiting for the owner (an unreadable list shows none: the Approvals tab has the truth). */
	const approvals = loadOf(useApprovals());
	const awaiting = new Set(approvals.status === "ready" ? approvals.data.map((r) => r.workId) : []);
	return (
		<>
			<div className="flex flex-wrap items-center gap-2 px-4 pt-3">
				<label className="flex items-center gap-2 text-sm">
					<span className="sr-only">Workspace</span>
					<select aria-label="Workspace" className={SELECT} value={workspace} onChange={(e) => goTo(hashRoute("/work", { workspace: e.target.value }))}>
						{options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
					</select>
				</label>
				<input aria-label="Search work" placeholder="Search" className={`${SELECT} min-w-0 flex-1`} value={f.query} onChange={(e) => set({ query: e.target.value })} />
			</div>
			<Filters active={activeFilters(f)}>
				<select aria-label="Kind" className={SELECT} value={f.kind} onChange={(e) => set({ kind: e.target.value })}>
					<option value="">All kinds</option>
					{KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
				</select>
				<select aria-label="Stage" className={SELECT} value={f.stage} onChange={(e) => set({ stage: e.target.value })}>
					<option value="">All stages</option>
					{STAGES.map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}
				</select>
				<AssigneeSelect load={load} value={f.assignee} onChange={(assignee) => set({ assignee })} />
				<label className="flex min-h-11 items-center gap-2 text-sm">
					<input type="checkbox" className="size-5" checked={f.openOnly} onChange={(e) => set({ openOnly: e.target.checked })} />
					Open only
				</label>
				<label className="flex min-h-11 items-center gap-2 text-sm">
					<input type="checkbox" className="size-5" checked={f.showRetired} onChange={(e) => set({ showRetired: e.target.checked })} />
					Show graduated
				</label>
			</Filters>
			<QueryView load={load} loadingText="Loading work…" onRetry={list.refresh}>
				{(d) => <Tree items={d.items} truncated={d.truncated} filters={f} workspace={workspace} awaiting={awaiting} />}
			</QueryView>
		</>
	);
}

function AssigneeSelect({ load, value, onChange }: { load: Load<WorkList>; value: string; onChange: (v: string) => void }): ReactNode {
	const names = load.status === "ready" ? assigneesOf(load.data.items) : value ? [value] : [];
	return (
		<select aria-label="Assignee" className={SELECT} value={value} onChange={(e) => onChange(e.target.value)}>
			<option value="">Anyone</option>
			{names.map((n) => <option key={n} value={n}>{n}</option>)}
		</select>
	);
}

function Tree({ items, truncated, filters, workspace, awaiting }: { items: WorkRow[]; truncated: boolean; filters: WorkFilters; workspace: string; awaiting: ReadonlySet<string> }): ReactNode {
	const tree = buildTree(items, filters, workspace);
	if (tree.count === 0) return <StateBlock kind="empty" text={items.length === 0 ? "No work in this workspace yet." : "Nothing matches these filters."} />;
	return (
		<>
			{truncated ? <p className="px-4 pt-2 text-xs text-amber-700 dark:text-amber-400">Showing the first {items.length} items; narrow the workspace to see the rest.</p> : null}
			<p className="px-4 pt-2 text-xs text-neutral-500">{tree.count} {tree.count === 1 ? "item" : "items"}</p>
			<ul aria-label="Work" className="flex flex-col pb-4">
				{tree.groups.map((g) => <Node key={g.item.id || "inbox"} row={g} awaiting={awaiting} />)}
			</ul>
		</>
	);
}

function Node({ row, awaiting }: { row: TreeRow; awaiting: ReadonlySet<string> }): ReactNode {
	const { item } = row;
	const group = row.depth === 0;
	const pad = row.depth === 2 ? "pl-10" : row.depth === 1 ? "pl-7" : "pl-4";
	return (
		<li>
			{item.id === "" ? (
				<div className={`px-4 pt-4 pb-1 text-xs font-medium uppercase tracking-wide text-neutral-500`}>{item.title}</div>
			) : (
				<a href={hashRoute("/work", { id: item.id })} className={`flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 py-2 pr-4 hover:bg-neutral-500/10 ${pad} ${group ? "font-medium" : ""}`}>
					<span className="min-w-0 flex-1 truncate text-sm">{item.title}</span>
					{row.blockedBy.length > 0 ? <Chip tone="bad">blocked</Chip> : null}
					{awaiting.has(item.id) ? <Chip tone="warn">awaiting approval</Chip> : null}
					{item.stage ? <Chip tone={stageTone(item.stage)}>{stageLabel(item.stage, item.kind)}</Chip> : null}
					{row.progress ? <span className="text-xs text-neutral-500">{row.progress}</span> : null}
					{item.assignee && (isDeliverableKind(item.kind) || row.depth > 0) ? <span className="text-xs text-neutral-500">{item.assignee}</span> : null}
					{isRetired(item) ? <Chip>{item.graduated !== undefined ? "graduated" : "archived"}</Chip> : null}
				</a>
			)}
			{row.children.length > 0 ? <ul>{row.children.map((c) => <Node key={c.item.id} row={c} awaiting={awaiting} />)}</ul> : null}
		</li>
	);
}


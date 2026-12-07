"use client";
import { ArrowLeft, Check, ChevronDown } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "../../../shared/ui/cn";
import { pushEscLayer } from "../../../shared/ui/dismiss";
import { zClass } from "../../../shared/ui/z-layers";
import { useWritesEnabled } from "../../../shared/app/app";
import { QueryView } from "../../../shared/query/query-view";
import { loadOf, useNoticed } from "../../../shared/query/hooks";
import { useWorkFacts } from "../../../shared/app/work-facts";
import { Button, Chip, List, Row } from "../../../shared/ui/page";
import { WorkIdChip } from "../../../shared/ui/work-id-chip";
import { useSystems } from "../../../shared/shell/systems-context";
import { kbRefs } from "../../../shared/ui/kb-refs";
import { KbMarkdown } from "../../../shared/ui/kb-markdown";
import { explainWorkError, useApprovals, useDecideRequest, useHoldWork, useMoveTargets, useUnholdWork, useUpdateWork, useWorkItem, useWorkWolves, type WorkDetail } from "../api";
import { goTo } from "../../../shared/shell/route-seam";
import { readerHash, workLinks } from "../links";
import { buildTaskGraph, hasTaskGraph } from "../model/task-graph";
import { STAGES, isRetired, itemFields, moveOptions, stageLabel, stageTone, type WorkRow } from "../model";
import { GraduationPanel } from "./graduation";
import { ProgressBar, TaskGraph } from "./task-graph";
import { Notice } from "./notice";
import { FeatureThreadButtons, NodeProgress } from "./feature-threads";

/** One item: `#/work?id=<full id>`. */
export function WorkDetailView({ id, embedded = false }: { id: string; embedded?: boolean }): ReactNode {
	const q = useWorkItem(id);
	const reload = q.refresh;
	return (
		<section className="flex flex-col pb-6">
			{loadOf(q).status === "ready" ? null : <TopRow embedded={embedded} />}
			<QueryView load={loadOf(q)} loadingText="Loading item…" onRetry={reload}>
				{(d) => <Detail id={id} d={d} reload={reload} embedded={embedded} />}
			</QueryView>
		</section>
	);
}

function Detail({ id, d, reload, embedded }: { id: string; d: WorkDetail; reload: () => void; embedded: boolean }): ReactNode {
	const facts = useWorkFacts();
	const x = itemFields(d.item);
	const it = d.item;
	const retired = isRetired({ archived: x.archived || undefined, graduated: x.graduated });
	const record = d.record?.record.trim() ?? "";
	/** The knowledge entries (`kb-<domain>-<id>`) the working document and the Record mention. */
	const { systems, hidden } = useSystems();
	/** Knowledge's `links.entry`, from the manifests the shell passes in; none when the system is absent or switched off on this device. */
	const entryLink = hidden.includes("knowledge") ? undefined : systems.find((s) => s.id === "knowledge")?.links["entry"];
	const refs = entryLink ? kbRefs(`${d.body ?? ""}\n${record}`) : [];
	return (
		<>
			<Actions key={`${it.stage}.${it.assignee ?? ""}`} id={id} d={d} retired={retired} embedded={embedded} />
			<header className="px-4 pt-2">
				<h1 className="text-lg font-medium">{it.title}</h1>
				<div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
					<Chip tone={stageTone(it.stage)}>{stageLabel(it.stage, it.kind)}</Chip>
					<Chip>{it.kind}</Chip>
					<Chip>{it.domain}</Chip>
					{it.assignee ? <Chip>{it.assignee}</Chip> : null}
					{retired ? <Chip>{x.graduated !== undefined ? "graduated" : "archived"}</Chip> : null}
					{it.partOf ? <span className="inline-flex items-center gap-1">Part of <WorkIdChip id={it.partOf} href={workLinks.item(it.partOf)} load={facts} /></span> : null}
				</div>
				{x.successCriteria ? <p className="mt-2 whitespace-pre-wrap text-sm text-muted-foreground">{x.successCriteria}</p> : null}
			</header>
			<PendingApproval id={id} />
			{it.kind === "feature" && !x.container && !retired ? <FeatureThreadButtons featureId={id} /> : null}
			<TasksSection d={d} />
			<Section title="Working document">
				{d.body ? <KbMarkdown text={d.body} /> : <p className="text-sm text-muted-foreground">No working document yet.</p>}
			</Section>
			<Section title="Record">
				{record ? <pre className="whitespace-pre-wrap break-words text-sm font-sans">{record}</pre> : <p className="text-sm text-muted-foreground">The Record is empty.</p>}
				{d.recordError ? <p role="alert" className="text-sm text-red-600 dark:text-red-400">The Record could not be read: {d.recordError}</p> : null}
				{d.record?.log?.length ? <ul aria-label="Log" className="mt-2 text-xs text-muted-foreground">{d.record.log.map((l) => <li key={l}>{l}</li>)}</ul> : null}
			</Section>
			{refs.length > 0 ? (
				<Section title="Knowledge">
					<List label="Knowledge entries">{refs.map((ref) => <Row key={ref} title={<a href={entryLink?.(ref)} className="inline-flex min-h-11 items-center underline">{ref}</a>} />)}</List>
				</Section>
			) : null}
			{d.children.length > 0 ? (
				<Section title={`Inside (${d.children.length})`}>
					<List label="Children">{d.children.map((c) => <ItemRow key={c.id} row={c} />)}</List>
					{d.childrenTruncated ? <p className="text-xs text-amber-700 dark:text-amber-400">Showing the first {d.children.length} children; there are more.</p> : null}
				</Section>
			) : null}
			{x.dependsOn.length > 0 ? (
				<Section title="Depends on">
					<List label="Dependencies">{x.dependsOn.map((dep) => { const row = d.deps.find((r) => r.id === dep); return row ? <ItemRow key={dep} row={row} /> : <Row key={dep} title={<a href={workLinks.item(dep)} className="underline">{dep}</a>} />; })}</List>
				</Section>
			) : null}
			<GraduationPanel id={id} item={{ kind: it.kind, stage: it.stage, archived: x.archived || undefined, graduated: x.graduated, container: x.container }} onDone={reload} />
		</>
	);
}

/** A request wolves filed for this item and the owner has not decided: the amber block, with Approve and Reject (WK-12.10). */
function PendingApproval({ id }: { id: string }): ReactNode {
	const load = loadOf(useApprovals());
	const writes = useWritesEnabled();
	const { busy, notice, run } = useNoticed(useDecideRequest(), explainWorkError);
	const mine = load.status === "ready" ? load.data.filter((r) => r.workId === id) : [];
	if (mine.length === 0) return null;
	return (
		<section aria-label="Pending approval" className="mx-4 mt-4 flex flex-col gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
			<h2 className="font-medium">Pending approval</h2>
			<Notice notice={notice} />
			{mine.map((r) => (
				<div key={r.id} data-testid="pending-approval" className="flex flex-col gap-2">
					<p>{r.kind} requested by {r.requestedBy.wolf}{r.target ? ` (to ${r.target})` : ""}.</p>
					<div className="flex flex-wrap gap-2">
						<Button disabled={!writes || busy} onClick={() => void run({ rid: r.id, decision: "approve" }, "Approved.")}>Approve</Button>
						<Button danger disabled={!writes || busy} onClick={() => void run({ rid: r.id, decision: "reject" }, "Rejected.")}>Reject</Button>
					</div>
				</div>
			))}
		</section>
	);
}

function Section({ title, children }: { title: string; children: ReactNode }): ReactNode {
	return <section aria-label={title} className="flex flex-col gap-2 px-4 pt-4"><h2 className="text-sm font-medium">{title}</h2>{children}</section>;
}

function ItemRow({ row }: { row: WorkRow }): ReactNode {
	return (
		<Row title={<a href={workLinks.item(row.id)} className="underline">{row.title}</a>} status={<Chip tone={stageTone(row.stage)}>{stageLabel(row.stage)}</Chip>} detail={[row.kind, row.assignee ?? ""].filter(Boolean).join(" · ")} />
	);
}

/** The "← All work" link, unless the item sits in the docked panel. */
function BackLink({ embedded }: { embedded: boolean }): ReactNode {
	return embedded ? <span /> : <a href={workLinks.index()} className="inline-flex min-h-11 items-center gap-1 text-sm text-muted-foreground hover:underline"><ArrowLeft aria-hidden="true" className="size-4" />All work</a>;
}

/** The row shown while the item loads or fails: the link alone. */
function TopRow({ embedded }: { embedded: boolean }): ReactNode {
	return embedded ? null : <div className="px-4 pt-3"><BackLink embedded={false} /></div>;
}

/** A hand-built dropdown: a trigger and a right-anchored menu that closes on choice, outside press or Esc. */
function Dropdown({ id, label, shown, off, reason, children }: { id: string; label: string; shown: ReactNode; off: boolean; reason: string; children: (close: () => void) => ReactNode }): ReactNode {
	const [open, setOpen] = useState(false);
	const wrap = useRef<HTMLDivElement | null>(null);
	useEffect(() => {
		if (!open) return;
		const close = () => setOpen(false);
		const onDown = (e: Event) => { if (!wrap.current?.contains(e.target as Node)) close(); };
		document.addEventListener("pointerdown", onDown);
		const pop = pushEscLayer(close);
		return () => { document.removeEventListener("pointerdown", onDown); pop(); };
	}, [open]);
	return (
		<div ref={wrap} className="relative shrink-0">
			<button type="button" data-testid={`work-${id}-trigger`} aria-haspopup="menu" aria-expanded={open && !off} aria-label={off && reason ? `${label}: ${reason}` : label} title={off ? reason || undefined : undefined} disabled={off} onClick={() => setOpen(!open)} className="inline-flex min-h-11 items-center gap-1 rounded-md border border-border px-3 text-sm hover:bg-muted disabled:opacity-50">
				{shown}<ChevronDown aria-hidden="true" className="size-4" />
			</button>
			{open && !off ? <div role="menu" aria-label={label} className={cn("absolute right-0 top-full mt-1 w-72 max-h-vp-60 overflow-y-auto overscroll-contain rounded-md border border-border bg-popover text-popover-foreground shadow-md", zClass.dropdown)}>{children(() => setOpen(false))}</div> : null}
		</div>
	);
}

const ITEM = "flex min-h-11 w-full items-center gap-2 px-3 text-left text-sm hover:bg-muted";

/** The top row: back link on the left; Stage and Actions dropdowns on the right. The hub gates and refuses; an answer shows as a notice under the row. */
function Actions({ id, d, retired, embedded }: { id: string; d: WorkDetail; retired: boolean; embedded: boolean }): ReactNode {
	const writes = useWritesEnabled();
	const update = useNoticed(useUpdateWork(), explainWorkError);
	const hold = useNoticed(useHoldWork(), explainWorkError);
	const unhold = useNoticed(useUnholdWork(), explainWorkError);
	const busy = update.busy || hold.busy || unhold.busy;
	/** The last answer, whichever control gave it. */
	const notice = [update, hold, unhold].map((m) => m.notice).find((n) => n !== null) ?? null;
	/** Every write carries the etag this page loaded; a stale one (412) is "Changed elsewhere" and the item is read again. Without an etag nothing is sent. */
	const noEtag = d.etag === null;
	const etag = d.etag ?? "";
	const it = d.item;
	const [group, setGroup] = useState<"" | "assign" | "move">("");
	const wolves = loadOf(useWorkWolves());
	const targets = loadOf(useMoveTargets(it.domain, !retired));
	const moves = targets.status === "ready" ? moveOptions(targets.data.items, id) : [];
	const off = !writes || busy || retired || noEtag;
	const reason = !writes ? "Offline: changes are off until the hub answers" : retired ? "Archived/graduated items can't change" : noEtag ? "Reload to edit" : "";
	const names = wolves.status === "ready" ? wolves.data : [];
	const stages = STAGES.includes(it.stage) ? STAGES : [it.stage, ...STAGES];
	const pretty = (s: string) => s.replace(/_/g, " ");
	return (
		<div className="flex flex-col gap-1 px-4 pt-3">
			<div className="flex items-center justify-between gap-2">
				<BackLink embedded={embedded} />
				<div className="flex items-center gap-2">
					<Dropdown id="stage" label="Stage" shown={pretty(it.stage)} off={off} reason={reason}>
						{(close) => stages.map((s) => (
							<button key={s} type="button" role="menuitemradio" aria-checked={s === it.stage} className={ITEM} onClick={() => { close(); if (s !== it.stage) void update.run({ id, etag, body: { stage: s } }, `Moved to ${pretty(s)}.`); }}>
								<Check aria-hidden="true" className={cn("size-4", s === it.stage ? "" : "invisible")} />{pretty(s)}
							</button>
						))}
					</Dropdown>
					<Dropdown id="actions" label="Actions" shown="Actions" off={off} reason={reason}>
						{(close) => (
							<>
								<button type="button" role="menuitem" className={ITEM} onClick={() => { close(); void hold.run({ id, etag }, "Started."); }}>Start (hold)</button>
								<button type="button" role="menuitem" className={ITEM} onClick={() => { close(); void unhold.run({ id, etag }, "Released."); }}>Release</button>
								<button type="button" role="menuitem" aria-expanded={group === "assign"} className={cn(ITEM, "justify-between")} onClick={() => setGroup(group === "assign" ? "" : "assign")}>Reassign to<ChevronDown aria-hidden="true" className="size-4" /></button>
								{group === "assign" ? names.map((n) => <button key={n} type="button" role="menuitem" className={cn(ITEM, "pl-8")} onClick={() => { close(); void update.run({ id, etag, body: { assignee: n } }, `Reassigned to ${n}.`); }}>{n}</button>) : null}
								{moves.length > 0 ? <button type="button" role="menuitem" aria-expanded={group === "move"} className={cn(ITEM, "justify-between")} onClick={() => setGroup(group === "move" ? "" : "move")}>Move to<ChevronDown aria-hidden="true" className="size-4" /></button> : null}
								{group === "move" ? (
									<>
										{targets.status === "ready" && targets.data.truncated ? <p className="px-3 py-1 text-xs text-amber-700 dark:text-amber-400">Move targets are cut at {targets.data.items.length} items; some places may be missing.</p> : null}
										{moves.map((m) => <button key={m.to ?? "none"} type="button" role="menuitem" title={m.label} className={cn(ITEM, "pl-8")} onClick={() => { close(); void update.run({ id, etag, body: { moveTo: m.to ?? null } }, "Moved."); }}><span className="min-w-0 truncate">{m.label}</span></button>)}
									</>
								) : null}
							</>
						)}
					</Dropdown>
				</div>
			</div>
			<Notice notice={notice} />
		</div>
	);
}

/** A feature's tasks as a graph with its progress (WK-08). A task or issue has none; the Inbox is counted, not drawn. A node opens that task in the reader. */
function TasksSection({ d }: { d: WorkDetail }): ReactNode {
	const [selected, setSelected] = useState<string | null>(null);
	const it = d.item;
	const x = itemFields(it);
	const model = hasTaskGraph(it.kind) && d.children.length > 0 ? buildTaskGraph({ id: it.id, title: it.title, stage: it.stage, archived: x.archived, container: x.container, children: d.children.map((c) => ({ id: c.id, title: c.title, kind: c.kind, stage: c.stage, archived: c.archived === true, dependsOn: itemFields(c).dependsOn })) }) : null;
	if (!model || model.kind !== "graph") return null;
	return (
		<Section title="Tasks">
			<ProgressBar model={model} />
			<TaskGraph model={model} selectedId={selected} onSelect={(id) => setSelected((cur) => (cur === id ? null : id))} />
			{selected ? <NodeProgress id={selected} model={model} d={d} onClose={() => setSelected(null)} /> : null}
		</Section>
	);
}

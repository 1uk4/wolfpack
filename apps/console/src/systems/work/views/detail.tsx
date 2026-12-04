"use client";
import { ArrowLeft } from "lucide-react";
import { useState, type ReactNode } from "react";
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

const SELECT = "min-h-11 min-w-0 rounded-md border border-neutral-500/30 bg-transparent px-2 text-sm";

/** One item: `#/work?id=<full id>`. */
export function WorkDetailView({ id, embedded = false }: { id: string; embedded?: boolean }): ReactNode {
	const q = useWorkItem(id);
	const reload = q.refresh;
	return (
		<section className="flex flex-col pb-6">
			{embedded ? null : <div className="px-4 pt-3"><a href={workLinks.index()} className="inline-flex min-h-11 items-center gap-1 text-sm text-muted-foreground hover:underline"><ArrowLeft aria-hidden="true" className="size-4" />All work</a></div>}
			<QueryView load={loadOf(q)} loadingText="Loading item…" onRetry={reload}>
				{(d) => <Detail id={id} d={d} reload={reload} />}
			</QueryView>
		</section>
	);
}

function Detail({ id, d, reload }: { id: string; d: WorkDetail; reload: () => void }): ReactNode {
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
			<Actions key={`${it.stage}.${it.assignee ?? ""}`} id={id} d={d} retired={retired} />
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

/** Staging, hold and release, reassign and move: each one patch. The hub gates and refuses; a refusal shows as a notice. */
function Actions({ id, d, retired }: { id: string; d: WorkDetail; retired: boolean }): ReactNode {
	const writes = useWritesEnabled();
	const update = useNoticed(useUpdateWork(), explainWorkError);
	const hold = useNoticed(useHoldWork(), explainWorkError);
	const unhold = useNoticed(useUnholdWork(), explainWorkError);
	const busy = update.busy || hold.busy || unhold.busy;
	/** The last answer, whichever control gave it. */
	const notice = [update, hold, unhold].map((m) => m.notice).find((n) => n !== null) ?? null;
	/** Every write carries the etag this page loaded; a stale one (412) is "Changed elsewhere" and the item is read again (the mutation invalidates it). Without an etag nothing is sent. */
	const noEtag = d.etag === null;
	const etag = d.etag ?? "";
	const it = d.item;
	const [stage, setStage] = useState(it.stage);
	const [assignee, setAssignee] = useState("");
	const [to, setTo] = useState("");
	const wolves = loadOf(useWorkWolves());
	const targets = loadOf(useMoveTargets(it.domain, !retired));
	const moves = targets.status === "ready" ? moveOptions(targets.data.items, id) : [];
	const off = !writes || busy || retired || noEtag;
	const names = wolves.status === "ready" ? wolves.data : [];
	return (
		<section aria-label="Actions" className="flex flex-col gap-3 px-4 pt-4">
			<h2 className="text-sm font-medium">Actions</h2>
			<Notice notice={notice} />
			{!writes ? <p className="text-xs text-muted-foreground">Offline: changes are off until the hub answers.</p> : noEtag && !retired ? <p className="text-xs text-muted-foreground">Reload to edit.</p> : null}
			<div className="flex flex-wrap items-center gap-2">
				<select aria-label="Stage" className={SELECT} value={stage} onChange={(e) => setStage(e.target.value)} disabled={off}>
					{(STAGES.includes(it.stage) ? STAGES : [it.stage, ...STAGES]).map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}
				</select>
				<Button disabled={off || stage === it.stage} onClick={() => void update.run({ id, etag, body: { stage } }, `Moved to ${stage.replace(/_/g, " ")}.`)}>Change stage</Button>
				<Button disabled={off} onClick={() => void hold.run({ id, etag }, "Started.")}>Start (hold)</Button>
				<Button disabled={off} onClick={() => void unhold.run({ id, etag }, "Released.")}>Release</Button>
			</div>
			<div className="flex flex-wrap items-center gap-2">
				<select aria-label="Assignee" className={SELECT} value={assignee} onChange={(e) => setAssignee(e.target.value)} disabled={off}>
					<option value="">Reassign to…</option>
					{names.map((n) => <option key={n} value={n}>{n}</option>)}
				</select>
				<Button disabled={off || assignee === ""} onClick={() => void update.run({ id, etag, body: { assignee } }, `Reassigned to ${assignee}.`)}>Reassign</Button>
			</div>
			{targets.status === "ready" && targets.data.truncated ? <p className="text-xs text-amber-700 dark:text-amber-400">Move targets are cut at {targets.data.items.length} items; some places may be missing.</p> : null}
			{moves.length > 0 ? (
				<div className="flex flex-wrap items-center gap-2">
					<select aria-label="Move to" className={SELECT} value={to} onChange={(e) => setTo(e.target.value)} disabled={off}>
						<option value="">Move to…</option>
						{moves.map((m) => <option key={m.to ?? "none"} value={m.to ?? "none"}>{m.label}</option>)}
					</select>
					<Button disabled={off || to === ""} onClick={() => void update.run({ id, etag, body: { moveTo: to === "none" ? null : to } }, "Moved.")}>Move</Button>
				</div>
			) : null}
		</section>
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

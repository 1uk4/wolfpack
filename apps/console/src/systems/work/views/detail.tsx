"use client";
import { ArrowLeft } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useWritesEnabled } from "../../../shared/app/app";
import { LoadView } from "../../../shared/app/load-view";
import { useAction } from "../../../shared/app/use-action";
import { useLoad } from "../../../shared/app/use-load";
import { useWorkFacts } from "../../../shared/app/work-facts";
import { Button, Chip, List, Row } from "../../../shared/ui/page";
import { WorkIdChip } from "../../../shared/ui/work-id-chip";
import { useSystems } from "../../../shared/shell/systems-context";
import { kbRefs } from "../../../shared/ui/kb-refs";
import { useApprovals, useMoveTargets, useWorkApi, useWorkDetail, type WorkDetail } from "../api";
import { workLinks } from "../links";
import { STAGES, isRetired, itemFields, moveOptions, stageLabel, stageTone, type WorkRow } from "../model";
import { GraduationPanel } from "./graduation";
import { Notice } from "./notice";

const SELECT = "min-h-11 min-w-0 rounded-md border border-neutral-500/30 bg-transparent px-2 text-sm";

/** One item: `#/work?id=<full id>`. */
export function WorkDetailView({ id }: { id: string }): ReactNode {
	const { load, reload } = useWorkDetail(id);
	return (
		<section className="flex flex-col pb-6">
			<div className="px-4 pt-3"><a href={workLinks.index()} className="inline-flex min-h-11 items-center gap-1 text-sm text-neutral-500 hover:underline"><ArrowLeft aria-hidden="true" className="size-4" />All work</a></div>
			<LoadView load={load} loadingText="Loading item…" onRetry={reload}>
				{(d) => <Detail id={id} d={d} reload={reload} />}
			</LoadView>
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
				{x.successCriteria ? <p className="mt-2 whitespace-pre-wrap text-sm text-neutral-500">{x.successCriteria}</p> : null}
			</header>
			<PendingApproval id={id} />
			<Actions key={`${it.stage}.${it.assignee ?? ""}`} id={id} d={d} reload={reload} retired={retired} />
			<Section title="Working document">
				{d.body ? <pre className="whitespace-pre-wrap break-words text-sm font-sans">{d.body}</pre> : <p className="text-sm text-neutral-500">No working document yet.</p>}
			</Section>
			<Section title="Record">
				{record ? <pre className="whitespace-pre-wrap break-words text-sm font-sans">{record}</pre> : <p className="text-sm text-neutral-500">The Record is empty.</p>}
				{d.recordError ? <p role="alert" className="text-sm text-red-600 dark:text-red-400">The Record could not be read: {d.recordError}</p> : null}
				{d.record?.log?.length ? <ul aria-label="Log" className="mt-2 text-xs text-neutral-500">{d.record.log.map((l) => <li key={l}>{l}</li>)}</ul> : null}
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

/** A request wolves filed for this item and the owner has not decided: the item waits for it. Deciding is on the Approvals tab. */
function PendingApproval({ id }: { id: string }): ReactNode {
	const { load } = useApprovals();
	const mine = load.status === "ready" ? load.data.filter((r) => r.workId === id) : [];
	if (mine.length === 0) return null;
	return (
		<section aria-label="Pending approval" className="mx-4 mt-4 flex flex-col gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
			<h2 className="font-medium">Pending approval</h2>
			{mine.map((r) => <p key={r.id}>{r.kind} requested by {r.requestedBy.wolf}{r.target ? ` (to ${r.target})` : ""}.</p>)}
			<a href={workLinks.approvals()} className="inline-flex min-h-11 items-center underline">Decide in Approvals</a>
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
function Actions({ id, d, reload, retired }: { id: string; d: WorkDetail; reload: () => void; retired: boolean }): ReactNode {
	const api = useWorkApi();
	const writes = useWritesEnabled();
	const { busy, notice, run: runPlain } = useAction(reload);
	/** Every write carries the etag this page loaded; a stale one (412) is "Changed elsewhere" and the page reloads. Without an etag nothing is sent. */
	const noEtag = d.etag === null;
	const opts = { ifMatch: d.etag ?? "" };
	const run = (okText: string, fn: () => Promise<unknown>): void =>
		runPlain(okText, async () => {
			try {
				await fn();
			} catch (e) {
				const code = (e as { code?: string } | null)?.code;
				if (code === "precondition_failed") { reload(); throw new Error("Changed elsewhere; reloaded."); }
				// A conflict is the hub refusing this change (not a stale page): show its own words, not the shared "pack changed" text.
				if (code === "conflict" && e instanceof Error) throw new Error(e.message);
				throw e;
			}
		});
	const it = d.item;
	const [stage, setStage] = useState(it.stage);
	const [assignee, setAssignee] = useState("");
	const [to, setTo] = useState("");
	const wolves = useLoad("work.wolves", async () => (await api.wolves.list()).items.filter((w) => w.status !== "retired").map((w) => w.name), { snapshot: false }).load;
	const targets = useMoveTargets(it.domain, !retired).load;
	const moves = targets.status === "ready" ? moveOptions(targets.data.items, id) : [];
	const off = !writes || busy || retired || noEtag;
	const names = wolves.status === "ready" ? wolves.data : [];
	return (
		<section aria-label="Actions" className="flex flex-col gap-3 px-4 pt-4">
			<h2 className="text-sm font-medium">Actions</h2>
			<Notice notice={notice} />
			{!writes ? <p className="text-xs text-neutral-500">Offline: changes are off until the hub answers.</p> : noEtag && !retired ? <p className="text-xs text-neutral-500">Reload to edit.</p> : null}
			<div className="flex flex-wrap items-center gap-2">
				<select aria-label="Stage" className={SELECT} value={stage} onChange={(e) => setStage(e.target.value)} disabled={off}>
					{(STAGES.includes(it.stage) ? STAGES : [it.stage, ...STAGES]).map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}
				</select>
				<Button disabled={off || stage === it.stage} onClick={() => run(`Moved to ${stage.replace(/_/g, " ")}.`, () => api.work.update({ path: { id }, body: { stage } }, opts))}>Change stage</Button>
				<Button disabled={off} onClick={() => run("Started.", () => api.work.hold({ path: { id } }, opts))}>Start (hold)</Button>
				<Button disabled={off} onClick={() => run("Released.", () => api.work.unhold({ path: { id } }, opts))}>Release</Button>
			</div>
			<div className="flex flex-wrap items-center gap-2">
				<select aria-label="Assignee" className={SELECT} value={assignee} onChange={(e) => setAssignee(e.target.value)} disabled={off}>
					<option value="">Reassign to…</option>
					{names.map((n) => <option key={n} value={n}>{n}</option>)}
				</select>
				<Button disabled={off || assignee === ""} onClick={() => run(`Reassigned to ${assignee}.`, () => api.work.update({ path: { id }, body: { assignee } }, opts))}>Reassign</Button>
			</div>
			{targets.status === "ready" && targets.data.truncated ? <p className="text-xs text-amber-700 dark:text-amber-400">Move targets are cut at {targets.data.items.length} items; some places may be missing.</p> : null}
			{moves.length > 0 ? (
				<div className="flex flex-wrap items-center gap-2">
					<select aria-label="Move to" className={SELECT} value={to} onChange={(e) => setTo(e.target.value)} disabled={off}>
						<option value="">Move to…</option>
						{moves.map((m) => <option key={m.to ?? "none"} value={m.to ?? "none"}>{m.label}</option>)}
					</select>
					<Button disabled={off || to === ""} onClick={() => run("Moved.", () => api.work.update({ path: { id }, body: { moveTo: to === "none" ? null : to } }, opts))}>Move</Button>
				</div>
			) : null}
		</section>
	);
}

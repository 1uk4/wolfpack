"use client";
import { Info } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { loadOf, useNoticed } from "../../../shared/query/hooks";
import { QueryView } from "../../../shared/query/query-view";
import { hashRoute } from "../../../shared/manifest";
import { usePaneHeader } from "../../../shared/panes/pane-header";
import { goTo, useHashQuery } from "../../../shared/shell/route-seam";
import { Button, Chip, List, PageHeader, Row, StateBlock } from "../../../shared/ui/page";
import { BUSY_TEXT, CONSOLIDATE_IDLE, PROMOTE_IDLE, bannerOf, buildMemoryTreeRows, consolidateAnswerState, consolidateBusy, consolidateLine, consolidatePolling, CONSOLIDATE_POLL_MS, promoteBusy, promoteLine, promoteStartedState, reconcileConsolidate, reconcilePromote, type ConsolidateState, type PromoteState } from "../../../shared/memory-models";
import { SECTION_INFO, formatTopicSize, sortedTopics, sourceLabels, topicChip, topicFacts, topicsHeader } from "../../../shared/memory-models";
import { MessageResponse } from "../../../shared/ui/message";
import { useConsolidate, useKeepLocal, useMemoryNode, useMemoryStatus, useMemoryTopic, useMemoryTopics, useMemoryTree, useMemoryWolves, usePromote, type Status } from "../hooks";
import { SECTIONS, denCount, poolReading, sectionOf, type Section } from "../model";

const SECTION_KEY = "memory-panel-section";

/** `#/memory?wolf=<name>&section=observations|topics`: the wolf's pool, its observations by work item, and its session topics. */
export function MemoryPage(): ReactNode {
	const q = useHashQuery();
	const wolves = useMemoryWolves();
	const section = sectionOf(q.get("section") ?? saved());
	const wolf = q.get("wolf") ?? wolves.data?.[0] ?? null;
	usePaneHeader({ status: wolf ? <span className="text-xs text-muted-foreground">{wolf}</span> : undefined });
	const go = (next: Record<string, string>): void => goTo(hashRoute("/memory", { ...(wolf ? { wolf } : {}), section, ...next }));
	return (
		<section className="flex flex-col pb-6">
			<PageHeader title="Status" />
			{wolves.data && wolves.data.length > 1 ? (
				<div className="flex flex-wrap gap-2 px-4 pb-2" role="group" aria-label="Wolf">
					{wolves.data.map((w) => <button key={w} type="button" aria-pressed={w === wolf} className="min-h-11 rounded-md px-3 text-sm aria-pressed:bg-foreground/10" onClick={() => go({ wolf: w })}>{w}</button>)}
				</div>
			) : null}
			{wolf ? <WolfMemory wolf={wolf} section={section} setSection={(s) => { try { localStorage.setItem(SECTION_KEY, s); } catch { /* private mode */ } go({ section: s }); }} node={q.get("node")} setNode={(n) => go(n ? { node: n } : { node: "" })} /> : <StateBlock kind="empty" text="No wolves yet." />}
		</section>
	);
}

function saved(): string | null {
	try { return localStorage.getItem(SECTION_KEY); } catch { return null; }
}

function WolfMemory({ wolf, section, setSection, node, setNode }: { wolf: string; section: Section; setSection: (s: Section) => void; node: string | null; setNode: (id: string | null) => void }): ReactNode {
	const status = useMemoryStatus(wolf);
	const [consolidate, setConsolidate] = useState<ConsolidateState>(CONSOLIDATE_IDLE);
	const [promote, setPromote] = useState<PromoteState>(PROMOTE_IDLE);
	const refresh = status.refresh;
	const last = useRef(0);
	useEffect(() => { setConsolidate(CONSOLIDATE_IDLE); setPromote(PROMOTE_IDLE); }, [wolf]);
	useEffect(() => {
		const s = status.data;
		if (!s) return;
		setConsolidate((c) => reconcileConsolidate(c, s));
		setPromote((p) => reconcilePromote(p, s));
	}, [status.data]);
	// No v1 memory event exists yet (gap): the status is read again every 5 s while a job runs, and on window focus (at most every 5 s).
	useEffect(() => {
		if (!consolidatePolling(consolidate) && !(promote.phase === "running")) return;
		const t = setInterval(() => void refresh(), CONSOLIDATE_POLL_MS);
		return () => clearInterval(t);
	}, [consolidate, promote.phase, refresh]);
	useEffect(() => {
		const on = (): void => { if (document.visibilityState === "visible" && Date.now() - last.current >= 5000) { last.current = Date.now(); void refresh(); } };
		window.addEventListener("focus", on);
		return () => window.removeEventListener("focus", on);
	}, [refresh]);
	return (
		<QueryView load={loadOf(status)} loadingText="Loading memory status…" onRetry={refresh}>
			{(s) => (
				<>
					<Pool wolf={wolf} status={s} consolidate={consolidate} promote={promote} setConsolidate={setConsolidate} setPromote={setPromote} />
					<div role="group" aria-label="Memory section" className="grid grid-cols-2 gap-1 px-4 py-2">
						{SECTIONS.map((id) => (
							<button key={id} type="button" aria-pressed={section === id} className="min-h-11 rounded-md text-sm capitalize aria-pressed:bg-foreground/10" onClick={() => setSection(id)}>
								{id}
								<span title={SECTION_INFO[id]} aria-label={`About ${id}`} className="ml-1 inline-block align-middle"><Info className="size-3.5" aria-hidden /></span>
							</button>
						))}
					</div>
					{section === "observations" ? <Observations wolf={wolf} node={node} setNode={setNode} status={s} /> : <TopicsSection wolf={wolf} />}
				</>
			)}
		</QueryView>
	);
}

function Pool({ wolf, status, consolidate, promote, setConsolidate, setPromote }: { wolf: string; status: Status; consolidate: ConsolidateState; promote: PromoteState; setConsolidate: (s: ConsolidateState) => void; setPromote: (s: PromoteState) => void }): ReactNode {
	const banner = bannerOf(status);
	const reading = poolReading(status.pool);
	const cons = useNoticed(useConsolidate());
	const prom = useNoticed(usePromote());
	const active = status.state === "live" || status.state === "sandbox";
	const blocked = !active || promoteBusy(promote) || consolidateBusy(consolidate);
	const line = consolidateLine(consolidate);
	const pline = promoteLine(promote);
	const note = cons.notice ?? prom.notice;
	return (
		<div className="flex flex-col gap-2 px-4">
			{banner ? <div role="alert" className="rounded-md bg-red-500/15 px-3 py-2 text-sm text-red-700 dark:text-red-400"><strong>{banner.title}</strong>{banner.reason ? `: ${banner.reason}` : ""}</div> : null}
			<div className="flex items-center justify-between gap-2">
				<h2 className="text-sm font-medium">Pool</h2>
				<div className="flex gap-2">
					<Button disabled={blocked} title={promoteBusy(promote) ? BUSY_TEXT : undefined} onClick={() => { setConsolidate({ phase: "starting" }); void cons.run({ wolf }, "", (r) => setConsolidate(consolidateAnswerState(r))).then((ok) => { if (!ok) setConsolidate(CONSOLIDATE_IDLE); }); }}>{consolidateBusy(consolidate) ? "Consolidating…" : "Consolidate"}</Button>
					<Button disabled={blocked} onClick={() => { setPromote({ phase: "starting" }); void prom.run({ wolf }, "", (r) => setPromote(promoteStartedState(r))).then((ok) => { if (!ok) setPromote(PROMOTE_IDLE); }); }}>Promote</Button>
				</div>
			</div>
			{reading.fill !== null ? (
				<div role="progressbar" aria-label="Pool" aria-valuenow={Math.round(reading.fill * 100)} aria-valuemin={0} aria-valuemax={100} title={status.pool ? `${status.pool.count} observations` : undefined} className="h-1.5 overflow-hidden rounded-full bg-foreground/10">
					<div className="h-full bg-foreground/60" style={{ width: `${reading.fill * 100}%` }} />
				</div>
			) : null}
			<p className="text-xs text-muted-foreground">{reading.text}</p>
			{pline ? <p className="text-xs text-muted-foreground">{pline}</p> : null}
			{line ? <p className="text-xs text-muted-foreground">{line}</p> : null}
			{note && !note.ok ? <p role="alert" className="text-xs text-red-700 dark:text-red-400">{note.text}</p> : null}
			{status.pending ? <p className="text-xs text-amber-700 dark:text-amber-400">Saves stuck for {status.pending.stuck} group{status.pending.stuck === 1 ? "" : "s"}{status.pending.message ? `: ${status.pending.message}` : ""}</p> : null}
		</div>
	);
}

function Observations({ wolf, node, setNode, status }: { wolf: string; node: string | null; setNode: (id: string | null) => void; status: Status }): ReactNode {
	const tree = useMemoryTree(wolf);
	if (node) return <NodeDetail wolf={wolf} id={node} back={() => setNode(null)} />;
	return (
		<QueryView load={loadOf(tree)} loadingText="Loading observations…" onRetry={tree.refresh}>
			{(t) => {
				const rows = buildMemoryTreeRows(t).filter((r) => r.kind === "den" ? true : r.pending > 0 && !(r.kind === "feature" && r.itemArchived));
				const den = denCount(t, status.pool ?? { count: 0 });
				if (rows.every((r) => r.pending === 0)) return <StateBlock kind="empty" text="No pending observations." />;
				return (
					<List label="Observations">
						{rows.filter((r) => r.kind !== "den" || r.pending > 0).map((r) => (
							<Row key={`${r.kind}:${r.id}`} title={r.kind === "den" ? "Den" : r.kind === "feature" ? r.title : r.id} detail={r.kind === "feature" && r.tasks.length ? `${r.tasks.length} task${r.tasks.length === 1 ? "" : "s"}` : undefined} status={<Chip>{r.kind === "den" ? den ?? r.pending : r.pending}</Chip>}>
								<Button onClick={() => setNode(r.id)}>Open</Button>
							</Row>
						))}
					</List>
				);
			}}
		</QueryView>
	);
}

function NodeDetail({ wolf, id, back }: { wolf: string; id: string; back: () => void }): ReactNode {
	const obs = useMemoryNode(wolf, id);
	return (
		<div className="flex flex-col gap-2 px-4">
			<button type="button" className="min-h-11 self-start text-sm" onClick={back}>← Back to observations</button>
			<h3 className="text-sm font-medium">{id === "den" ? "Den" : id}</h3>
			<QueryView load={loadOf(obs)} loadingText="Loading…" onRetry={obs.refresh}>
				{(o) => o.pending.length === 0 ? <StateBlock kind="empty" text="Nothing pending." /> : (
					<ul className="flex flex-col gap-2">
						{o.pending.map((p) => <li key={p.id} className="text-sm"><span className="text-xs text-muted-foreground">{p.recordedAt ?? ""}</span><div className="whitespace-pre-wrap">{p.content}</div></li>)}
					</ul>
				)}
			</QueryView>
		</div>
	);
}

function TopicsSection({ wolf }: { wolf: string }): ReactNode {
	const topics = useMemoryTopics(wolf);
	const keep = useKeepLocal();
	return (
		<QueryView load={loadOf(topics)} loadingText="Loading topics…" onRetry={topics.refresh}>
			{(m) => (
				<>
					<p className="px-4 pb-1 text-xs text-muted-foreground">{topicsHeader(m)}</p>
					{m.topics.length === 0 ? <StateBlock kind="empty" text="No session topics." /> : (
						<List label="Session topics">
							{sortedTopics([...m.topics, ...m.retired]).map((t) => {
								const chip = topicChip(t);
								const src = sourceLabels(t.sources);
								return (
									<Row key={t.id} title={<a href={hashRoute("/memory/topic", { wolf, id: t.id })}>{t.title}</a>} detail={[formatTopicSize(t.bytes), ...src].join(" · ")} status={chip ? <span title={chip.title}><Chip tone={chip.tone === "warn" ? "warn" : chip.tone === "good" ? "ok" : "idle"}>{chip.label}</Chip></span> : null}>
										<label className="flex min-h-11 items-center gap-2 text-xs"><input type="checkbox" checked={t.keepLocal} onChange={(e) => void keep.run({ wolf, id: t.id, keepLocal: e.target.checked })} />Keep local</label>
									</Row>
								);
							})}
						</List>
					)}
				</>
			)}
		</QueryView>
	);
}

/** `#/memory/topic?wolf=<name>&id=<topic>`: one session topic with its facts, Promote, Keep local and its markdown. */
export function MemoryTopicPage(): ReactNode {
	const q = useHashQuery();
	const wolf = q.get("wolf");
	const id = q.get("id");
	const body = useMemoryTopic(wolf, id);
	const topics = useMemoryTopics(wolf);
	const keep = useNoticed(useKeepLocal());
	const prom = useNoticed(usePromote());
	usePaneHeader({ status: body.data ? <span className="text-xs text-muted-foreground">{body.data.title}</span> : undefined });
	if (!wolf || !id) return <StateBlock kind="empty" text="No topic chosen." />;
	const row = topics.data ? [...topics.data.topics, ...topics.data.retired].find((t) => t.id === id) : undefined;
	return (
		<section className="flex flex-col gap-2 pb-6">
			<PageHeader title={body.data?.title ?? id} actions={<a className="text-sm" href={hashRoute("/memory", { wolf })}>Back to Memory</a>} />
			<QueryView load={loadOf(body)} loadingText="Loading topic…" onRetry={body.refresh}>
				{(t) => (
					<div className="flex flex-col gap-3 px-4">
						{row ? <dl className="grid grid-cols-[auto_1fr] gap-x-3 text-sm">{topicFacts(row).map((f) => <div key={f.key} className="contents"><dt className="text-muted-foreground">{f.key}</dt><dd>{f.entryIds ? f.entryIds.map((e) => <a key={e} className="mr-2" href={hashRoute("/kb/entry", { id: e })}>{e}</a>) : f.value}</dd></div>)}</dl> : null}
						<div className="flex gap-2">
							<Button disabled={prom.busy} onClick={() => void prom.run({ wolf, ids: [id] }, "Promote started.")}>Promote</Button>
							<Button disabled={keep.busy} onClick={() => void keep.run({ wolf, id, keepLocal: !(row?.keepLocal ?? false) }, "")}>{row?.keepLocal ? "Keep local: on" : "Keep local"}</Button>
						</div>
						{prom.notice ? <p className="text-xs text-muted-foreground">{prom.notice.text}</p> : null}
						{keep.notice && !keep.notice.ok ? <p className="text-xs text-red-700 dark:text-red-400">{keep.notice.text}</p> : null}
						<MessageResponse>{t.body}</MessageResponse>
					</div>
				)}
			</QueryView>
		</section>
	);
}

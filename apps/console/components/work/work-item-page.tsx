"use client";

/** A work item page body (/kb/work/[id]): header facts, links to parent / dependencies, plan and Record. */
import { useEffect, useRef, useState } from "react";
import { Loading } from "@/components/states/states";
import { useRouter, useSearchParams } from "next/navigation";
import { XIcon } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { WorkGraphSection } from "@/components/work/work-graph-section";
import { KbMarkdown } from "@/components/kb/kb-markdown";
import { fetchWolves, fetchWorkList, fetchWorkRecord } from "@/components/kb/kb-client";
import { openReaderLink, useOpenWorkItem } from "@/components/work/work-reader-nav";
import { TopBar } from "@/components/shell/top-bar";
import { WorkBadges } from "@/components/work/work-badges";
import { PendingApprovalBlock } from "@/components/work/approval-request";
import { GraduateButton } from "@/components/work/graduate-button";
import { GraduationDetails } from "@/components/work/graduation-details";
import { useLibrarian } from "@/components/kb/use-librarian";
import { loadThreadButtons, runThreadButton } from "@/components/work/feature-thread-actions";
import { graduateState, buildTaskGraph, featureThreadWolves, resolveWork, threadButtonLabel, workHref, composeItemDocument, workRecordView, workWolfCandidates, type FeatureThreadButton, type WorkRecordResponse } from "@/src/core";

export type WorkPageState =
	| { kind: "loading" }
	| { kind: "unavailable" }
	| { kind: "not_found" }
	| { kind: "error"; message: string }
	| { kind: "ready"; item: WorkRecordResponse; parent: WorkRecordResponse | null; /** The wolf that served the record (reads for the graph's progress panel go to it). */ wolf?: string; /** Wolves a feature thread can open on (features only). */ threadWolves?: string[]; /** Per-wolf thread state (none / open / closed); without it every wolf offers "Open thread". */ threadButtons?: FeatureThreadButton[]; /** Set when the item is ready to graduate (features and initiatives): the Graduate button shows, run on the assignee wolf. */ graduate?: { assignee?: string; ready: boolean; reason: string } };

export function WorkItemPage({ id, onClose, onOpenTask, chrome, onTitle }: { id: string; /** "none" hides the page top bar (title, Full page, close) when a shell hosts the page. Default "full". */ chrome?: "full" | "none"; /** Called with the item title once loaded, and again if it changes. */ onTitle?: (title: string) => void; /** Reader-panel mode: draws a close button and fills its container. */ onClose?: () => void; /** Overrides the default navigation to the full page (the reader switches item in place). */ onOpenTask?: (id: string) => void }) {
	const { librarian, loading } = useLibrarian();
	const router = useRouter();
	const openWork = useOpenWorkItem();
	const [fetched, setFetched] = useState<{ id: string; state: WorkPageState } | null>(null);

	useEffect(() => {
		if (loading) return;
		let cancelled = false;
		const done = (state: WorkPageState) => {
			if (!cancelled) setFetched({ id, state });
		};
		void (async () => {
			// candidates: [librarian, ...other online wolves]; the hook does not expose its wolves list, so fetch it once here
			const w = await fetchWolves();
			const hit = await resolveWork(workWolfCandidates(librarian, w.ok ? w.data.wolves : []), id, fetchWorkRecord);
			if (hit.kind === "none") return done({ kind: "unavailable" });
			if (!hit.result.ok) {
				return done(hit.result.reason === "not_found" ? { kind: "not_found" } : { kind: "error", message: hit.result.message });
			}
			const item = hit.result.data;
			let parent: WorkRecordResponse | null = null;
			if (!item.record.trim() && item.partOf) {
				const p = await fetchWorkRecord(hit.wolf, item.partOf);
				if (p.ok) parent = p.data;
			}
			const threadWolves = item.kind === "feature" && w.ok ? featureThreadWolves(w.data.wolves) : [];
			const threadButtons = threadWolves.length > 0 && !item.container ? await loadThreadButtons(item.id, threadWolves) : undefined;
			let graduate: { assignee?: string; ready: boolean; reason: string } | undefined;
			if ((item.kind === "feature" || item.kind === "initiative") && item.domain) {
				const list = await fetchWorkList(hit.wolf, item.domain, true, 30_000);
				const rows = list.ok ? list.data.items : null;
				const self = rows?.find((r) => r.id === item.id);
				const kids = rows ? rows.filter((r) => r.partOf === item.id).map((r) => ({ stage: r.stage, kind: r.kind, graduated: !!r.graduated })) : null;
				const gs = self ? graduateState({ kind: item.kind, stage: item.stage, graduated: !!self.graduated, standing: self.standing }, kids) : null;
				if (self && gs?.show) graduate = { ...(self.assignee ? { assignee: self.assignee } : {}), ready: gs.ready, reason: gs.reason };
			}
			done({ kind: "ready", item, parent, wolf: hit.wolf, threadWolves, threadButtons, ...(graduate ? { graduate } : {}) });
		})();
		return () => {
			cancelled = true;
		};
	}, [librarian, loading, id]);

	const state: WorkPageState = fetched?.id === id && !loading ? fetched.state : { kind: "loading" };
	const [threadError, setThreadError] = useState<string | null>(null);
	const openThread = async (b: FeatureThreadButton) => {
		setThreadError(null);
		const r = await runThreadButton(b, id);
		if (r.ok) router.push(r.href);
		else setThreadError(r.message);
	};
	return <WorkItemView id={id} state={state} onOpenTask={onOpenTask ?? openWork} onOpenThread={openThread} threadError={threadError} onClose={onClose} chrome={chrome} onTitle={onTitle} />;
}

const LABEL = "font-mono text-[11px] uppercase tracking-wide text-muted-foreground";

/** Presentational half (SSR-testable). */
export function WorkItemView({ id, state, onOpenTask, onOpenThread, threadError, onClose, chrome = "full", onTitle }: { id: string; chrome?: "full" | "none"; onTitle?: (title: string) => void; onClose?: () => void; state: WorkPageState; onOpenTask?: (id: string) => void; onOpenThread?: (b: FeatureThreadButton) => void; threadError?: string | null }) {
	const item = state.kind === "ready" ? state.item : null;
	const title = item?.title;
	const titleRef = useRef(onTitle);
	titleRef.current = onTitle;
	useEffect(() => {
		if (title) titleRef.current?.(title);
	}, [title]);
	return (
		<div className={onClose ? "flex h-full min-h-0 flex-col" : "flex h-app flex-col"} data-testid="work-item-page" data-work={id} data-state={state.kind}>
			{chrome !== "none" && <TopBar>
				<h1 className="min-w-0 truncate font-title text-3xl tracking-tight">{item?.title ?? id}</h1>
				{onClose && (
					<Link href={workHref(id)} className="ml-auto shrink-0 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground" data-testid="work-reader-full">
						Full page
					</Link>
				)}
				{onClose && (
					<Button size="icon-xs" variant="ghost" className="shrink-0 max-md:size-11" aria-label="Close" data-testid="work-reader-close" onClick={onClose}>
						<XIcon />
					</Button>
				)}
			</TopBar>}
			<div className="min-h-0 flex-1 overflow-y-auto">
				<div className={`mx-auto px-6 py-8 ${item && (item.kind === "feature" || item.kind === "initiative") && (item.children?.length ?? 0) > 0 ? "max-w-6xl" : "max-w-3xl"}`}>
					{state.kind === "loading" && <Loading size="sm" />}
					{state.kind === "unavailable" && (
						<p className="text-sm text-muted-foreground" role="status">
							No wolf is online to serve this work item.
						</p>
					)}
					{state.kind === "not_found" && (
						<p className="text-sm text-muted-foreground" role="status">
							No work item <code className="font-mono">{id}</code>.
						</p>
					)}
					{state.kind === "error" && (
						<p className="text-sm text-destructive" role="alert">
							Could not load this work item: {state.message}
						</p>
					)}
					{state.kind === "ready" && <WorkBody item={state.item} parent={state.parent} wolf={state.wolf} onOpenTask={onOpenTask} threadWolves={state.threadWolves} threadButtons={state.threadButtons} graduate={state.graduate} onOpenThread={onOpenThread} threadError={threadError} />}
				</div>
			</div>
		</div>
	);
}

function WorkBody({ wolf, item, parent, onOpenTask, threadWolves = [], threadButtons, graduate, onOpenThread, threadError }: { wolf?: string; graduate?: { assignee?: string; ready: boolean; reason: string }; item: WorkRecordResponse; parent: WorkRecordResponse | null; onOpenTask?: (id: string) => void; threadWolves?: string[]; threadButtons?: FeatureThreadButton[]; onOpenThread?: (b: FeatureThreadButton) => void; threadError?: string | null }) {
	// Exactly `?view=graduation&wolf=<name>` (the batch card's "More details" link) shows the prepared graduation on top.
	const params = useSearchParams();
	const graduationWolf = params?.get("view") === "graduation" ? params.get("wolf") : null;
	const record = workRecordView(item, parent);
	const doc = composeItemDocument(item, { record: record.markdown, inheritedFrom: record.fromParent });
	const graph = item.kind === "feature" || item.kind === "initiative" ? buildTaskGraph(item, item) : null;
	const deps = item.dependsOn ?? [];
	return (
		<article>
			<WorkBadges kind={item.kind} stage={item.stage} domain={item.domain} className="mb-4" />
			{graduationWolf && <GraduationDetails itemId={item.id} wolf={graduationWolf} assignee={graduate?.assignee} ready={!!graduate?.ready} reason={graduate?.reason ?? "this item cannot be graduated"} />}
			<PendingApprovalBlock workId={item.id} />
			{graduate?.ready && (
				<div className="mb-4" data-testid="work-page-graduate">
					<GraduateButton itemId={item.id} assignee={graduate.assignee} via="work" title={item.title} />
				</div>
			)}
			{item.kind === "feature" && !item.container && threadWolves.length > 0 && <OpenThread buttons={threadButtons ?? threadWolves.map((wolf): FeatureThreadButton => ({ wolf, state: "none" }))} onOpen={onOpenThread} error={threadError} />}
			<dl className="mb-6 flex flex-wrap gap-x-6 gap-y-2 text-sm">
				{item.partOf && (
					<div data-fact="parent">
						<dt className={LABEL}>part of</dt>
						<dd>
							<a href={workHref(item.partOf)} onClick={(e) => openReaderLink(e, onOpenTask, item.partOf!)} className="underline underline-offset-2">
								{parent?.title ?? item.partOf}
							</a>
						</dd>
					</div>
				)}
				{deps.length > 0 && (
					<div data-fact="dependsOn">
						<dt className={LABEL}>depends on</dt>
						<dd className="flex flex-wrap gap-x-3">
							{deps.map((d) => (
								<a key={d} href={workHref(d)} onClick={(e) => openReaderLink(e, onOpenTask, d)} className="underline underline-offset-2">
									{d}
								</a>
							))}
						</dd>
					</div>
				)}
			</dl>
			{graph?.kind === "graph" && graph.nodes.length > 0 && (
				<section className="mb-8" data-section="tasks">
					<h2 className={`${LABEL} mb-2`}>Tasks</h2>
					<WorkGraphSection model={graph} wolf={wolf} domain={item.domain} onOpenTask={onOpenTask} />
				</section>
			)}
			<section data-section="document">
				{doc ? (
					<KbMarkdown density="normal">{doc}</KbMarkdown>
				) : (
					<p className="text-sm text-muted-foreground">Nothing written yet.</p>
				)}
			</section>
		</article>
	);
}



/** "Open thread": a thread on a wolf bound to this feature (one wolf: a button; several: a button per wolf). */
function OpenThread({ buttons, onOpen, error }: { buttons: FeatureThreadButton[]; onOpen?: (b: FeatureThreadButton) => void; error?: string | null }) {
	return (
		<div className="mb-4 flex flex-wrap items-center gap-2" data-testid="open-feature-thread">
			{buttons.map((b) => (
				<button
					key={b.wolf}
					type="button"
					data-wolf={b.wolf}
					data-thread-state={b.state}
					onClick={() => onOpen?.(b)}
					className="rounded-md border border-border px-3 py-1 text-sm hover:bg-accent"
				>
					{threadButtonLabel(b, buttons.length > 1)}
				</button>
			))}
			{error && (
				<span className="text-sm text-destructive" role="alert">
					{error}
				</span>
			)}
		</div>
	);
}

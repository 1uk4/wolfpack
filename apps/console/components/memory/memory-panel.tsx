"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Empty, ErrorState, Loading } from "@/components/states/states";
import { ChevronLeftIcon, ChevronRightIcon, ChevronsLeftIcon, ChevronsRightIcon, InfoIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { fetchSessionTopics, putKeepLocal, fetchMemoryNode, fetchMemoryObservations, fetchMemoryStatus, fetchMemoryTree, fetchWorkRecord, postConsolidate, postPromote } from "@/components/kb/kb-client";
import { WorkIdChip } from "@/components/work/work-id-chip";
import { ContextSection } from "@/components/thread/context-section";
import { useMemoryEvents } from "@/components/memory/memory-events";
import { useOptionalServerEvent, useOptionalServerResync } from "@/components/shell/server-events";
import {
	BUSY_TEXT,
	MEMORY_PANEL_OPEN_KEY,
	PROMOTE_IDLE,
	actionBlock,
	memoryActionsFor,
	applyPromoteEvent,
	bannerOf,
	blockedLabel,
	CONSOLIDATE_IDLE,
	applyConsolidateEvent,
	consolidateAnswerState,
	CONSOLIDATE_POLL_MS,
	consolidateBusy,
	consolidatePolling,
	consolidateLine,
	reconcileConsolidate,
	settleConsolidatePost,
	type ConsolidateState,
	reconcilePromote,
	pendingWarning,
	workApiWarning,
	type KeyMachine,
	type PoolPending,
	buildMemoryTreeRows,
	DEN_GROUP,
	groupObservations,
	type MemoryNodeObservations,
	type MemoryTree,
	focusRefetchDue,
	formatTopicSize,
	topicSecondLine,
	sortedTopics,
	topicsHeader,
	MEMORY_PANEL_SECTION_KEY,
	parseSection,
	serializeSection,
	type PanelSection,
	type MemoryTopics,
	latestOnly,
	parseOpen,
	poolSummary,
	promoteLine,
	promoteStartedState,
	refreshPlan,
	settlePromotePost,
	serializeOpen,
	SECTION_INFO,
	type GroupInfo,
	type PoolObservation,
	type MemoryStatus,
	type PromoteState,
} from "@/src/core";

/** A section heading with an ⓘ that explains the section on hover or focus. */
function SectionHeading({ label, info }: { label: string; info: string }) {
	return (
		<h3 className="mb-1 flex items-center gap-1 text-xs font-medium uppercase text-muted-foreground">
			{label}
			<TooltipProvider>
				<Tooltip>
					<TooltipTrigger asChild>
						<button type="button" aria-label={`About ${label}`} className="inline-flex rounded text-muted-foreground/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring" data-testid="memory-section-info">
							<InfoIcon className="size-3" aria-hidden />
						</button>
					</TooltipTrigger>
					<TooltipContent side="left" className="max-w-72 normal-case text-left leading-snug">{info}</TooltipContent>
				</Tooltip>
			</TooltipProvider>
		</h3>
	);
}

const REFRESH_DEBOUNCE_MS = 250;
/** A work item's title/stage is looked up again once it is this old (stages change; a failed lookup retries too). */
const INFO_TTL_MS = 60_000;


/**
 * The thread's Memory panel (flex sibling of the conversation column): off/inert banner, pool gauge with its
 * consolidate / promote actions, the observation pool (loaded from wolfd on open, refetched on every live capture,
 * grouped into the den and work items) and, at the top, the Context row (live context, Compact). It shows no
 * tasks: work items open in the large task view. Collapse state persists in localStorage (wolfpack.memory-panel.open.v1).
 */
export function MemoryPanel({ wolf, threadId, slug, embedded = false }: {
	wolf: string;
	threadId: string;
	/** The thread's route slug: the context routes are keyed by it (no slug, no Context section). */
	slug?: string;
	/** Inside the panel host: body only; the host owns the aside, header, collapse and open state. */
	embedded?: boolean;
}) {
	const [open, setOpen] = useState(true);
	useEffect(() => {
		if (embedded) return;
		try {
			setOpen(parseOpen(localStorage.getItem(MEMORY_PANEL_OPEN_KEY)));
		} catch {}
	// eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only read of the stored open state; embedded does not change over the panel's life
	}, []);
	const toggle = () => {
		const next = !open;
		setOpen(next);
		try {
			localStorage.setItem(MEMORY_PANEL_OPEN_KEY, serializeOpen(next));
		} catch {}
	};

	const [section, setSection] = useState<PanelSection>("observations");
	useEffect(() => {
		try {
			setSection(parseSection(localStorage.getItem(MEMORY_PANEL_SECTION_KEY)));
		} catch {}
	}, []);
	const chooseSection = (next: PanelSection) => {
		setSection(next);
		try {
			localStorage.setItem(MEMORY_PANEL_SECTION_KEY, serializeSection(next));
		} catch {}
	};

	const [status, setStatus] = useState<MemoryStatus | null>(null);
	const [statusError, setStatusError] = useState<string | null>(null);
	/** The wolf's observation pool (null until the first load) and the work items' titles/stages looked up for its groups. */
	const [obsPool, setObsPool] = useState<PoolObservation[] | null>(null);
	const [poolError, setPoolError] = useState<string | null>(null);
	const [poolPending, setPoolPending] = useState<PoolPending | null>(null);
	const [poolBlocked, setPoolBlocked] = useState<"work-api-unavailable" | undefined>(undefined);
	const [tree, setTree] = useState<MemoryTree | null>(null);
	const [treeError, setTreeError] = useState<string | null>(null);
	const [treeVersion, setTreeVersion] = useState(0);
	const [groupInfo, setGroupInfo] = useState<Record<string, GroupInfo | undefined>>({});
	/** The group whose observations are open: DEN_GROUP or a work id; null = the list. */
	const [openGroup, setOpenGroup] = useState<string | null>(null);
	const [promote, setPromote] = useState<PromoteState>(PROMOTE_IDLE);
	const [consolidate, setConsolidate] = useState<ConsolidateState>(CONSOLIDATE_IDLE);
	const [note, setNote] = useState<string | null>(null);
	/** The pack keys state, fetched once on mount (never polled). Null until it answers, or when the request fails: the buttons then stay. */
	const [keys, setKeys] = useState<{ machines?: KeyMachine[] } | null>(null);
	useEffect(() => {
		const ac = new AbortController();
		fetch("/api/pack/machines/keys", { signal: ac.signal })
			.then(async (r) => (r.ok ? ((await r.json()) as { machines?: KeyMachine[] }) : null))
			.then((b) => { if (!ac.signal.aborted) setKeys(b); })
			.catch(() => {});
		return () => ac.abort();
	}, []);
	const actions = memoryActionsFor(keys);

	const statusReq = useRef(0);
	const poolReq = useRef(latestOnly());
	/** When each work id's info was fetched (success or failure), so lookups are not repeated every event. */
	const infoAt = useRef(new Map<string, number>());

	/** `maxAgeMs` undefined = the store's mount age; live refreshes (events, focus, actions) pass 0 to revalidate. */
	const refreshStatus = useCallback(async (maxAgeMs?: number) => {
		const req = ++statusReq.current;
		const r = await fetchMemoryStatus(wolf, threadId, maxAgeMs);
		if (req !== statusReq.current) return;
		if (r.ok) {
			setStatus(r.data);
			// wolfd knows whether a promote runs: a page that mounts mid-run shows it, and a finished one shows its result
			setPromote((s) => reconcilePromote(s, r.data));
			setConsolidate((s) => reconcileConsolidate(s, r.data));
			setStatusError(null);
		} else setStatusError(r.message);
	}, [wolf, threadId]);

	const refreshPool = useCallback(async (maxAgeMs?: number) => {
		const guard = poolReq.current;
		const token = guard.start();
		const [r, t] = await Promise.all([fetchMemoryObservations(wolf, maxAgeMs), fetchMemoryTree(wolf, maxAgeMs)]);
		if (!guard.isCurrent(token)) return;
		if (r.ok) {
			setObsPool(r.data.observations);
			setPoolPending(r.data.pending ?? null);
			setPoolBlocked(r.data.blocked);
			setPoolError(null);
		} else setPoolError(r.message);
		if (t.ok) {
			setTree(t.data);
			setTreeError(null);
			setTreeVersion((v) => v + 1);
		} else setTreeError(t.message);
	}, [wolf]);

	// Titles and stages of the work items the pool mentions (the group's work, else its feature); the id stands in when a lookup fails.
	useEffect(() => {
		if (!obsPool) return;
		const now = Date.now();
		// the groups' own items, and the feature whose Record blocks a group
		const keys = new Set<string>();
		for (const g of groupObservations(obsPool)) {
			if (g.kind === "work") keys.add(g.key);
			if (g.blockedKey) keys.add(g.blockedKey);
		}
		const load = (key: string, withParent: boolean) => {
			if (now - (infoAt.current.get(key) ?? -Infinity) < INFO_TTL_MS) return;
			infoAt.current.set(key, now);
			void fetchWorkRecord(wolf, key).then((r) => {
				if (!r.ok) return;
				const partOf = r.data.partOf || undefined;
				setGroupInfo((m) => ({ ...m, [key]: { title: r.data.title || key, stage: r.data.stage || undefined, ...(r.data.archived ? { archived: true } : {}), partOf } }));
				// the parent feature: its title and stage head the tree (a feature has no parent of its own to follow)
				if (partOf && withParent) load(partOf, false);
			});
		};
		for (const key of keys) load(key, true);
	}, [obsPool, wolf]);

	// Trailing-debounced refetch of status + pool: event bursts coalesce.
	const dirty = useRef(false);
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const flush = useCallback(() => {
		if (timer.current) clearTimeout(timer.current);
		timer.current = null;
		dirty.current = false;
		// the pool is read whenever the status is (a capture, consolidation, promote or archive all change both)
		void refreshStatus(0);
		void refreshPool(0);
	}, [refreshStatus, refreshPool]);
	const schedule = useCallback(() => {
		dirty.current = true;
		if (timer.current) clearTimeout(timer.current);
		timer.current = setTimeout(flush, REFRESH_DEBOUNCE_MS);
	}, [flush]);
	useEffect(
		() => () => {
			if (timer.current) clearTimeout(timer.current);
		},
		[],
	);

	useEffect(() => {
		setObsPool(null);
		setTree(null);
		setPoolError(null);
		setGroupInfo({});
		infoAt.current.clear();
		setOpenGroup(null);
		setPromote(PROMOTE_IDLE);
		setConsolidate(CONSOLIDATE_IDLE);
		void refreshStatus();
		void refreshPool();
	}, [refreshStatus, refreshPool]);
	// Refetch when the window regains focus, debounced via schedule(), only while visible, at most once per 5s.
	const lastFocus = useRef(0);
	useEffect(() => {
		const onFocus = () => {
			const now = Date.now();
			if (!focusRefetchDue(document.visibilityState === "visible", now, lastFocus.current)) return;
			lastFocus.current = now;
			schedule();
		};
		window.addEventListener("focus", onFocus);
		return () => window.removeEventListener("focus", onFocus);
	}, [schedule]);

	// What changes the bind state or the pool: this thread's own change (a bind), a memory event, a reconnect.
	useOptionalServerEvent("thread-updated", (p) => {
		if (p.wolf === wolf && p.thread.id === threadId) schedule();
	});
	useOptionalServerEvent("needs-you-changed", (p) => {
		if (p.wolf === wolf && p.threadId === threadId && p.kind === "status") schedule();
	});
	useOptionalServerResync(() => schedule());

	useMemoryEvents(
		wolf,
		(e) => {
			if (e.type.startsWith("promote_")) setPromote((s) => applyPromoteEvent(s, e));
			if (e.type.startsWith("consolidate_")) {
				setConsolidate((s) => applyConsolidateEvent(s, e));
				setNote(null); // a stale "memory is busy" note must not hide the job's line
			}
			if (refreshPlan(e, []).status) schedule();
		},
		() => flush(),
	);

	const pline = promoteLine(promote);
	// While a job runs, re-read the status every 5 s (stops when it is no longer running or the panel unmounts).
	const polling = consolidatePolling(consolidate);
	useEffect(() => {
		if (!polling) return;
		const t = setInterval(() => { void refreshStatus(0); }, CONSOLIDATE_POLL_MS);
		return () => clearInterval(t);
	}, [polling, refreshStatus]);
	const consolidating = consolidateBusy(consolidate);
	const cline = consolidateLine(consolidate);
	const block = actionBlock({ status, promote, consolidating });

	// The wolf answers at once with a job (a long consolidation must not time the request out); the result arrives as
	// a consolidate_finished event or in the status. An old wolfd answers with the counts: shown straight away.
	const startConsolidate = async () => {
		setNote(null);
		setConsolidate({ phase: "starting" });
		const r = await postConsolidate(wolf);
		if (r.ok) setConsolidate((s) => settleConsolidatePost(s, consolidateAnswerState(r.data)));
		else {
			setConsolidate((s) => settleConsolidatePost(s, CONSOLIDATE_IDLE));
			setNote(r.code === "memory_busy" ? BUSY_TEXT : r.message);
		}
		void refreshStatus(0);
		void refreshPool(0);
	};
	const startPromote = async () => {
		setNote(null);
		setPromote({ phase: "starting" });
		const r = await postPromote(wolf);
		if (r.ok) setPromote((s) => settlePromotePost(s, promoteStartedState(r.data)));
		else {
			setPromote((s) => settlePromotePost(s, PROMOTE_IDLE));
			setNote(r.message);
		}
	};

	const banner = status ? bannerOf(status) : null;
	const pool = status ? poolSummary(status.pool) : null;
	const content = (
		<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3">
			{statusError && !status ? <p className="text-muted-foreground" data-testid="memory-status-error">Memory status unavailable: {statusError}</p> : null}
			{banner ? (
				<div className="rounded-md border border-destructive/40 px-3 py-2 text-destructive" data-testid="memory-banner" data-tone={banner.tone}>
					<div className="font-medium">{banner.title}</div>
					<div className="text-xs">{banner.reason}</div>
				</div>
			) : null}

			{slug ? <ContextSection wolf={wolf} slug={slug} threadId={threadId} /> : null}

			{pool ? (
				<section data-testid="memory-pool">
					<div className="mb-1 flex items-center justify-between gap-2">
						<h3 className="text-xs font-medium uppercase text-muted-foreground">Pool</h3>
						<div className="flex items-center gap-1" data-testid="memory-actions">
							{actions.hidden ? (
								<span className="text-xs text-muted-foreground" data-testid="memory-needs-key">{actions.note}</span>
							) : (
								<>
									<Button size="xs" variant="ghost" disabled={block !== null} onClick={startConsolidate}>
										{consolidating ? "Consolidating…" : "Consolidate"}
									</Button>
									<Button size="xs" variant="ghost" disabled={block !== null} onClick={startPromote}>
										Promote
									</Button>
								</>
							)}
						</div>
					</div>
					<div className="relative h-1.5 rounded bg-muted" title={`Consolidation ${pool.triggerText}`} data-testid="memory-trigger">
						<div className="h-full rounded bg-foreground/60" style={{ width: `${Math.round(pool.fill * 100)}%` }} />
					</div>
					<p className="mt-1 text-xs text-muted-foreground" data-testid="memory-pool-line">
						<span title={pool.observationsText} data-testid="memory-observations">{pool.tokensText}</span>
					</p>
					{pline ? <p className="text-xs text-muted-foreground" data-testid="memory-promote">{pline}</p> : null}
					{note ?? cline ? <p className="text-xs text-muted-foreground" data-testid="memory-note">{note ?? cline}</p> : null}
				</section>
			) : (
				<div data-testid="memory-actions-fallback">
					{note ? <p className="text-xs text-muted-foreground" data-testid="memory-note">{note}</p> : null}
				</div>
			)}

			<div role="group" aria-label="Memory section" className="mt-3 grid grid-cols-2 gap-0.5 rounded-md bg-muted p-0.5 text-xs" data-testid="memory-section-toggle">
				{([["observations", "Observations"], ["topics", "Topics"]] as const).map(([key, label]) => (
					<button
						key={key}
						type="button"
						aria-pressed={section === key}
						data-testid={`memory-section-${key}`}
						onClick={() => chooseSection(key)}
						className={`rounded px-2 py-1 transition-colors max-md:min-h-11 ${section === key ? "bg-background font-medium text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
					>
						{label}
					</button>
				))}
			</div>
			{section === "topics" ? (
				<TopicsSection wolf={wolf} />
			) : (
				<ObservationsSection wolf={wolf} observations={{ tree, error: treeError ?? poolError, pool: obsPool, pending: poolPending, blocked: poolBlocked, info: groupInfo, open: openGroup, onOpen: setOpenGroup, version: treeVersion }} />
			)}
		</div>
	);
	if (embedded) return content;

	if (!open) {
		return (
			<aside className="flex w-9 shrink-0 flex-col items-center border-l border-border py-2" data-testid="memory-panel" data-open="false">
				<Button variant="ghost" size="icon" aria-label="Open status panel" onClick={toggle} className="hit-area-row">
					<ChevronsLeftIcon />
				</Button>
			</aside>
		);
	}

	return (
		<aside className="relative flex w-80 shrink-0 flex-col border-l border-border text-sm" data-testid="memory-panel" data-open="true">
			<div className="flex h-10 shrink-0 items-center justify-between border-b border-border px-3">
				<span className="font-medium">Status</span>
				<Button variant="ghost" size="icon" aria-label="Collapse status panel" onClick={toggle} className="hit-area-row">
					<ChevronsRightIcon />
				</Button>
			</div>
			{content}
		</aside>
	);
}

/** One line per session topic: title (links to the topic page), size, keep-local checkbox. A second line only for a non-active state or real sources. */
function TopicsSection({ wolf }: { wolf: string }) {
	const [topics, setTopics] = useState<MemoryTopics | null>(null);
	const [error, setError] = useState<string | null>(null);
	const load = useCallback(async () => {
		const r = await fetchSessionTopics(wolf);
		// An older wolfd or a stub can answer with another shape: show it as unavailable, never crash the panel.
		if (r.ok && Array.isArray(r.data?.topics)) { setTopics(r.data); setError(null); }
		else { setTopics(null); setError(r.ok ? "unexpected response" : r.message); }
	}, [wolf]);
	useEffect(() => { void load(); }, [load]);
	const toggle = async (id: string, keepLocal: boolean) => {
		const r = await putKeepLocal(wolf, id, keepLocal);
		if (!r.ok) setError(r.message);
		await load();
	};
	return (
		<section className="mt-3" data-testid="memory-topics">
			<SectionHeading label="Topics" info={SECTION_INFO.topics} />
			{topics && topics.topics.length > 0 && <p className="mb-1 text-[11px] text-muted-foreground" data-testid="memory-topics-header">{topicsHeader(topics)}</p>}
			{topics === null ? (
				error ? <ErrorState>Topics unavailable: {error}</ErrorState> : <Loading />
			) : topics.topics.length === 0 ? (
				<Empty>No session topics.</Empty>
			) : (
				<ul className="flex min-w-0 flex-col gap-1">
					{sortedTopics(topics.topics).map((t) => {
						const second = topicSecondLine(t);
						return (
							<li key={t.id} className="flex flex-col gap-0.5 px-1.5 py-1 text-xs" data-testid="memory-topic-row">
								<div className="flex items-center gap-1.5">
									<a href={`/wolf/${encodeURIComponent(wolf)}/memory/topic/${encodeURIComponent(t.id)}`} className="min-w-0 truncate font-medium underline-offset-2 hover:underline" data-testid="memory-topic-link">{t.title}</a>
									{second?.chip && <span title={second.chip.title} className={`ml-auto shrink-0 rounded-full px-1.5 text-[10px] ${second.chip.tone === "warn" ? "bg-amber-50 text-amber-700" : "bg-muted text-muted-foreground"}`} data-testid="memory-topic-chip">{second.chip.label}</span>}
									<span className={`shrink-0 text-[10px] text-muted-foreground${second?.chip ? "" : " ml-auto"}`}>{formatTopicSize(t.bytes)}</span>
									<input type="checkbox" aria-label="Keep local" title="Keep local" className="shrink-0" checked={t.keepLocal} onChange={(e) => void toggle(t.id, e.target.checked)} />
								</div>
								{second && second.sources.length > 0 && (
									<div className="flex min-w-0 items-center gap-1.5">
										<span className="min-w-0 truncate text-[10px] text-muted-foreground">{second.sources.join(", ")}</span>
									</div>
								)}
							</li>
						);
					})}
				</ul>
			)}
		</section>
	);
}

const chipOf = (id: string) => (
	<span role="presentation" className="shrink-0" data-testid="memory-obs-chip" onClick={(e) => e.stopPropagation()}>
		<WorkIdChip id={id} />
	</span>
);

/**
 * The observation tree, live only (the home branch's `/memory/tree` endpoint; its `archived` counts are never shown).
 * The Den is the first entry, a category of its own set apart by a divider; then each feature (title, chip, total pending)
 * with its "Feature notes" row and its tasks indented beneath, one line each; then unresolved work. Items whose stage is
 * archived, or with nothing pending, are left out (a feature header stays while it has live tasks). Tapping a row lists
 * that node's pending observations; Back returns. Blocked/backoff notes come from the pool.
 */
export function ObservationsSection({ wolf, observations }: {
	wolf: string;
	observations: {
		tree: MemoryTree | null;
		error: string | null;
		pool: PoolObservation[] | null;
		pending?: PoolPending | null;
		/** The response's pool-level `blocked`: one section warning, never a per-group label. */
		blocked?: "work-api-unavailable";
		info: Readonly<Record<string, GroupInfo | undefined>>;
		open: string | null;
		onOpen: (id: string | null) => void;
		/** Bumps when the tree was refetched, so an open node reloads. */
		version?: number;
	};
}) {
	const { tree, pool, info, open } = observations;
	const latest = Object.fromEntries((pool ? groupObservations(pool) : []).map((g) => [g.key, g.latest]));
	const rows = tree ? buildMemoryTreeRows(tree, latest) : [];
	const archivedItem = (id: string, flag?: boolean) => (flag ?? info[id]?.archived) === true;
	const blocked = new Map((pool ? groupObservations(pool) : []).filter((g) => g.blocked).map((g) => [g.key, g]));
	const blockedNote = (id: string) => {
		const g = blocked.get(id);
		return g ? <span className="block truncate text-[11px] text-amber-600" data-testid="memory-obs-blocked">{blockedLabel(g, info)}</span> : null;
	};
	const titleOf = (id: string): string => {
		if (id === DEN_GROUP) return "Den";
		for (const r of rows) {
			if (r.kind === "feature") {
				if (r.id === id) return r.title;
				const t = r.tasks.find((x) => x.id === id);
				if (t) return t.title;
			}
		}
		return info[id]?.title || id;
	};

	if (open) return <NodeDetail wolf={wolf} id={open} label={titleOf(open)} version={observations.version ?? 0} onBack={() => observations.onOpen(null)} />;

	// A row: optional inline chip, then a button with the label (empty = chip alone), the pending count and the blocked line.
	const item = (key: string, id: string, label: string, count: number, o: { nested?: boolean; chip?: boolean; den?: boolean; divider?: boolean }) => (
		<li key={key} className={`flex items-center gap-1.5 rounded px-1.5 py-1 text-xs transition-colors hover:bg-accent${o.nested ? " ml-4" : ""}${o.divider ? " mb-1 border-b border-border pb-1" : ""}`} {...(o.den ? { "data-testid": "memory-den" } : {})}>
			{o.chip ? chipOf(id) : null}
			<button type="button" className="flex min-w-0 flex-1 flex-col text-left focus-visible:ring-2 focus-visible:ring-ring" data-testid={`memory-obs-group-${id}`} data-count={count} onClick={() => observations.onOpen(id)}>
				<span className="flex w-full min-w-0 items-center justify-between gap-2">
					<span className="min-w-0 truncate">{label}</span>
					<span className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
						<span className="rounded-full bg-muted px-1.5 text-[10px]" data-testid="memory-obs-count">{count}</span>
						<ChevronRightIcon className="size-3" />
					</span>
				</span>
				{blockedNote(id)}
			</button>
		</li>
	);

	const den = rows.find((r) => r.kind === "den");
	const featureRows = rows.flatMap((r) => {
		if (r.kind !== "feature") return [];
		const tasks = r.tasks.filter((t) => t.pending > 0 && !archivedItem(t.id, t.itemArchived));
		const notes = r.own.pending > 0 && !archivedItem(r.id, r.itemArchived) ? r.own.pending : 0;
		if (tasks.length === 0 && notes === 0) return [];
		return [{ f: r, tasks, notes, total: notes + tasks.reduce((n, t) => n + t.pending, 0) }];
	});
	const otherRows = rows.filter((r) => r.kind === "other" && r.pending > 0 && !archivedItem(r.id));
	const workCount = featureRows.length + otherRows.length;
	const showDen = !!den && den.pending > 0;
	const empty = !showDen && workCount === 0;

	return (
		<section data-testid="memory-feed" className="min-w-0">
			<SectionHeading label="Observations" info={SECTION_INFO.observations} />
			{workApiWarning(observations.blocked) ? <p className="rounded bg-amber-50 px-1.5 py-1 text-[11px] text-amber-700" data-testid="memory-obs-work-api-warning">{workApiWarning(observations.blocked)}</p> : null}
			{pendingWarning(observations.pending) ? <p className="rounded bg-amber-50 px-1.5 py-1 text-[11px] text-amber-700" data-testid="memory-obs-pending-warning">{pendingWarning(observations.pending)}</p> : null}
			{tree === null ? (
				observations.error ? <ErrorState data-testid="memory-obs-state">Observations unavailable: {observations.error}</ErrorState> : <Loading data-testid="memory-obs-state" />
			) : empty ? (
				<Empty>No pending observations.</Empty>
			) : (
				<ul className="flex min-w-0 flex-col gap-1" data-testid="memory-obs-groups">
					{showDen ? item("den", DEN_GROUP, "Den", den!.pending, { den: true, divider: workCount > 0 }) : null}
					{featureRows.flatMap(({ f, tasks, notes, total }) => [
						<li key={`feature-${f.id}`} className="flex items-center gap-1.5 px-1.5 py-1 text-xs" data-testid="memory-obs-feature" data-count={total}>
							<span className="min-w-0 truncate font-medium">{f.title && f.title !== f.id ? f.title : ""}</span>
							{chipOf(f.id)}
							<span className="ml-auto shrink-0 rounded-full bg-muted px-1.5 text-[10px] text-muted-foreground" data-testid="memory-obs-total">{total}</span>
						</li>,
						...(notes ? [item(`notes-${f.id}`, f.id, "Feature notes", notes, { nested: true })] : []),
						...tasks.map((t) => item(t.id, t.id, t.title && t.title !== t.id ? t.title : "", t.pending, { nested: true, chip: true })),
					])}
					{otherRows.map((r) => item(r.id, r.id, info[r.id]?.title && info[r.id]!.title !== r.id ? info[r.id]!.title : "", r.pending, { chip: true }))}
				</ul>
			)}
		</section>
	);
}

/** One node's pending observations (archived ones are never listed). */
function NodeDetail({ wolf, id, label, version, onBack }: { wolf: string; id: string; label: string; version: number; onBack: () => void }) {
	const [node, setNode] = useState<MemoryNodeObservations | null>(null);
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		let live = true;
		void fetchMemoryNode(wolf, id).then((r) => {
			if (!live) return;
			if (r.ok) {
				setNode(r.data);
				setError(null);
			} else setError(r.message);
		});
		return () => {
			live = false;
		};
	}, [wolf, id, version]);
	return (
		<section data-testid="memory-feed" className="min-w-0">
			<button
				type="button"
				className="-ml-1 mb-1 flex min-h-11 w-full items-center gap-1 rounded px-1 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
				aria-label="Back to observations"
				data-testid="memory-obs-back"
				onClick={onBack}
			>
				<ChevronLeftIcon className="size-4 shrink-0" />
				<span className="min-w-0 break-words">{label}</span>
			</button>
			{node === null ? (
				error ? <ErrorState data-testid="memory-obs-state">Observations unavailable: {error}</ErrorState> : <Loading data-testid="memory-obs-state" />
			) : (
				<ul className="flex min-w-0 flex-col gap-2" data-testid="memory-obs-items" data-group={id}>
					{node.pending.map((o) => (
						<li key={o.id} className="text-xs" data-testid="memory-obs-item">
							{o.recordedAt ? <div className="text-muted-foreground">{o.recordedAt}</div> : null}
							<div className="whitespace-pre-wrap break-words">{o.content}</div>
						</li>
					))}
					{node.pending.length === 0 ? <li className="text-xs text-muted-foreground">Nothing pending.</li> : null}
				</ul>
			)}
		</section>
	);
}

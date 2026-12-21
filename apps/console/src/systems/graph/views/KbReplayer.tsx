"use client";
// The Knowledge tab of the graph page's dock: a 24h timeline scrubber (A) over a newest-first batch list (B). What is lit on the canvas goes through the replay bus.
import { ChevronDown, ChevronRight, Pause, Play } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { EmptyState, ErrorState, LoadingState } from "../../../shared/ui/states";
import { useGraph, useKbChanges } from "../hooks";
import { enrichChanges, batchOffset, FIRE_GAP_MS, FIRE_MS, groupBatches, MAX_HOVER_FIRES, nodeIdsOf, replaySchedule, WINDOW_MS, type Batch } from "../model/kb-replay";
import { openGraphItem } from "../model/open-graph-item";
import { replayBus } from "../model/replay-bus";

const hhmm = (t: number): string => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const countText = (c: Record<string, number>): string => Object.entries(c).map(([k, n]) => `${n} ${k}`).join(" · ");

export function KbReplayer(): ReactNode {
	const graph = useGraph();
	const q = useKbChanges();
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => { if (q.data) setNow(Date.now()); }, [q.data]);
	// While this tab is mounted and the page visible: tick `now` once a minute. No timed re-read: the data is the shared KB activity cache, refetched once per open when older than 60s (and by Retry).
	useEffect(() => {
		const id = setInterval(() => { if (!document.hidden) setNow(Date.now()); }, 60_000);
		return () => clearInterval(id);
	}, []);
	const batches = useMemo(() => groupBatches(enrichChanges(q.data ?? [], graph.data?.kb.nodes ?? [], graph.data?.kb.edges ?? []), now), [q.data, graph.data?.kb, now]);
	const [playhead, setPlayhead] = useState<number | null>(null); // null: now
	const [playing, setPlaying] = useState(false);
	const [selected, setSelected] = useState<string | null>(null);
	const [open, setOpen] = useState<string | null>(null);
	const T = playhead ?? now;
	const liveSchedule = useMemo(() => replaySchedule(batches), [batches]);
	// Frozen at Play start: a data refresh or minute tick must not restart or re-index a play in progress.
	const frozen = useRef(liveSchedule);
	if (!playing) frozen.current = liveSchedule;
	const schedule = frozen.current;

	// One-shot fires of a batch (hover, select, timeline click): its entries in turn, FIRE_GAP_MS apart; a new one replaces the one in progress.
	const timers = useRef<Array<ReturnType<typeof setTimeout>>>([]);
	const stopFires = (): void => { for (const t of timers.current) clearTimeout(t); timers.current = []; };
	const fireBatch = (b: Batch): void => {
		stopFires();
		[...b.changes].reverse().slice(0, MAX_HOVER_FIRES).forEach((c, i) => { timers.current.push(setTimeout(() => replayBus.fire(nodeIdsOf(c)), i * FIRE_GAP_MS)); });
	};
	useEffect(() => stopFires, []);

	// Play: the schedule runs on a clock that skips dead time; the playhead follows the batch being fired and the play ends back at "now".
	const elapsed = useRef(0);
	useEffect(() => {
		if (!playing) return;
		if (schedule.length === 0) { setPlaying(false); return; }
		stopFires();
		const end = schedule[schedule.length - 1]!.atMs + FIRE_MS;
		if (elapsed.current >= end) elapsed.current = 0;
		const base = elapsed.current;
		const t0 = performance.now();
		let next = schedule.findIndex((f) => f.atMs >= base);
		if (next < 0) next = schedule.length;
		let raf = 0;
		const step = (): void => {
			const el = base + performance.now() - t0;
			elapsed.current = el;
			while (next < schedule.length && schedule[next]!.atMs <= el) {
				const f = schedule[next++]!;
				replayBus.fire(nodeIdsOf(f.change));
				setPlayhead(Date.parse(f.change.at));
			}
			if (el >= end) { elapsed.current = 0; setPlaying(false); setPlayhead(null); } else raf = requestAnimationFrame(step);
		};
		raf = requestAnimationFrame(step);
		return () => cancelAnimationFrame(raf);
	}, [playing, schedule]); // schedule is frozen while playing, so it never re-runs mid-play

	// Scrubbing or clicking the timeline: fire the batch at or just before the playhead (once per batch).
	const lastScrub = useRef<string | null>(null);
	const scrubTo = (v: number): void => {
		setPlaying(false);
		setPlayhead(v >= now ? null : v);
		const b = batches.find((x) => x.at <= v);
		if (b && b.id !== lastScrub.current) fireBatch(b);
		lastScrub.current = b?.id ?? null;
		elapsed.current = b ? batchOffset(liveSchedule, b.id) : 0;
	};

	if (q.error && !q.data) return <ErrorState message="Couldn't load the KB changes" detail={q.error.message} onRetry={() => { void q.refresh(); }} />;
	if (!q.data) return <LoadingState label="Loading KB changes…" />;
	if (batches.length === 0) return <EmptyState title="No changes in the last 24 hours" hint="Filings show here as the wolves write." />;

	const total = batches.reduce((n, b) => n + b.changes.length, 0);
	const maxSize = Math.max(...batches.map((b) => b.changes.length));
	const pos = (t: number): number => ((t - (now - WINDOW_MS)) / WINDOW_MS) * 100;
	return (
		<div className="flex min-w-0 flex-col gap-3">
			{q.failed.length > 0 && (
				<p className="flex items-center gap-2 text-xs text-destructive">Couldn't load {q.failed.join(", ")}.
					<button type="button" onClick={() => { void q.refresh(); }} className="inline-flex min-h-11 items-center underline">Retry</button>
				</p>
			)}
			<p className="text-xs text-muted-foreground">Last 24h ·{q.allDomains ? "" : " wolfpack only for now ·"} {batches.length} {batches.length === 1 ? "batch" : "batches"} · {total} {total === 1 ? "change" : "changes"}</p>
			<div className="flex items-center gap-2">
				<button type="button" aria-label={playing ? "Pause" : "Play"} onClick={() => setPlaying((p) => !p)} className="inline-flex size-11 shrink-0 items-center justify-center rounded-md border border-border hover:bg-foreground/10">
					{playing ? <Pause className="size-4" aria-hidden /> : <Play className="size-4" aria-hidden />}
				</button>
				<div className="relative h-11 min-w-0 flex-1">
					{batches.map((b) => (
						<button key={b.id} type="button" aria-label={`${b.kind} at ${hhmm(b.at)}, ${b.changes.length} changes`} onClick={() => { lastScrub.current = null; scrubTo(b.at); }}
							className="group absolute bottom-3 top-0 flex w-11 -translate-x-1/2 items-end justify-center" style={{ left: `${pos(b.at)}%` }}>
							<span aria-hidden className="block w-1.5 rounded-sm bg-primary/70 group-hover:bg-primary" style={{ height: `${20 + (b.changes.length / maxSize) * 80}%` }} />
						</button>
					))}
					<input type="range" aria-label="Playhead" min={now - WINDOW_MS} max={now} step={1000} value={T} onChange={(e) => scrubTo(Number(e.target.value))} className="absolute inset-x-0 bottom-0 h-6 w-full cursor-pointer" />
				</div>
			</div>
			<div className="flex justify-between text-[11px] text-muted-foreground"><span>-24h</span><span>{playhead === null ? "now" : hhmm(T)}</span></div>
			<ul className="flex flex-col gap-1.5" aria-label="Batches">
				{batches.map((b) => <BatchRow key={b.id} b={b} selected={selected === b.id} expanded={open === b.id} onHover={(on) => { if (on && !playing) fireBatch(b); }} onSelect={() => { setSelected((s) => (s === b.id ? null : b.id)); if (!playing) fireBatch(b); }} onExpand={() => setOpen((o) => (o === b.id ? null : b.id))} />)}
			</ul>
		</div>
	);
}

function BatchRow({ b, selected, expanded, onHover, onSelect, onExpand }: { b: Batch; selected: boolean; expanded: boolean; onHover: (on: boolean) => void; onSelect: () => void; onExpand: () => void }): ReactNode {
	const Chev = expanded ? ChevronDown : ChevronRight;
	return (
		<li className={`rounded-md border ${selected ? "border-primary bg-primary/10" : "border-border"}`} onMouseEnter={() => onHover(true)} onMouseLeave={() => onHover(false)}>
			<div className="flex items-stretch">
				<button type="button" onClick={onSelect} aria-pressed={selected} className="min-h-11 min-w-0 flex-1 px-2 py-1 text-left text-sm outline-none focus-visible:border-ring">
					<span className="font-medium">{hhmm(b.at)}</span> <span className="text-muted-foreground">{b.kind}</span>
					<span className="block truncate text-xs text-muted-foreground">{countText(b.counts)}{b.domains.length ? ` · ${b.domains.join(", ")}` : ""}</span>
				</button>
				<button type="button" aria-label={expanded ? "Hide entries" : "Show entries"} aria-expanded={expanded} onClick={onExpand} className="inline-flex size-11 shrink-0 items-center justify-center hover:bg-foreground/10"><Chev className="size-4" aria-hidden /></button>
			</div>
			{expanded ? (
				<ul className="border-t border-border">
					{b.changes.map((c) => (
						<li key={`${c.entryId}@${c.at}`}>
							<button type="button" onClick={(e) => openGraphItem({ kind: "kb", id: c.entryId, ...(c.title ? { title: c.title } : {}) }, { newPane: e.metaKey || e.ctrlKey })} className="min-h-11 w-full px-2 py-1 text-left text-sm hover:bg-foreground/10">
								<span className="block truncate">{c.title ?? c.entryId}</span>
								<span className="block truncate text-xs text-muted-foreground">{c.action}{c.path ? ` · ${c.path.map((p) => p.title).join(" › ")}` : ""}</span>
							</button>
						</li>
					))}
				</ul>
			) : null}
		</li>
	);
}

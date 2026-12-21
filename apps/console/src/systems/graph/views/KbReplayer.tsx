"use client";
// The Knowledge tab of the graph page's dock: a 24h timeline scrubber (A) over a newest-first batch list (B). Playing fires each batch's paths through the live KB nerve draw
// on a replay clock (replay bus); only a hovered or selected batch is highlighted statically.
import { ChevronDown, ChevronRight, Pause, Play } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { EmptyState, ErrorState, LoadingState } from "../../../shared/ui/states";
import { useGraph, useKbChanges } from "../hooks";
import { enrichChanges, groupBatches, setOfBatch, WINDOW_MS, type Batch } from "../model/kb-replay";
import { activePulses, batchPulses, NERVE_LIFE_MS, REPLAY_TOTAL_MS, scheduleFires } from "../model/kb-replay-fire";
import { openGraphItem } from "../model/open-graph-item";
import { nerveBus, replayBus } from "../model/replay-bus";

/** A scrub this close (replay ms) to a batch's fire time lands on it and fires it from the start. */
const SNAP_MS = 400;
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
	// Replay clock (ms, 0..end): the 24h window compressed to REPLAY_TOTAL_MS, batches in time order, each fired no earlier than the previous one's nerve is over. null: idle, nothing fires.
	const timeline = useMemo(() => {
		const asc = [...batches].sort((x, y) => x.at - y.at);
		const fires = scheduleFires(asc.map((b) => ((b.at - (now - WINDOW_MS)) / WINDOW_MS) * REPLAY_TOTAL_MS));
		const fireOf = new Map(asc.map((b, i) => [b.id, fires[i]!] as const));
		const fired = asc.map((b, i) => batchPulses(b, fires[i]!));
		return { fireOf, pulses: fired.flatMap((f) => f.pulses), moreOf: new Map(asc.map((b, i) => [b.id, fired[i]!.more] as const)), end: Math.max(REPLAY_TOTAL_MS, (fires[fires.length - 1] ?? 0) + NERVE_LIFE_MS) };
	}, [batches, now]);
	const { end } = timeline;
	const [clock, setClock] = useState<number | null>(null);
	const [playing, setPlaying] = useState(false);
	const [hover, setHover] = useState<string | null>(null);
	const [selected, setSelected] = useState<string | null>(null);
	const [open, setOpen] = useState<string | null>(null);
	const C = clock ?? end;
	const fire = (id: string): void => { const at = timeline.fireOf.get(id); if (at !== undefined) { setClock(at); setPlaying(true); } };

	useEffect(() => {
		if (!playing) return;
		const start = clock === null || clock >= end ? 0 : clock;
		const t0 = performance.now();
		let raf = 0;
		const step = (): void => {
			const c = start + (performance.now() - t0);
			if (c >= end) { setPlaying(false); setClock(null); } else { setClock(c); raf = requestAnimationFrame(step); }
		};
		raf = requestAnimationFrame(step);
		return () => cancelAnimationFrame(raf);
		// Deliberately not depending on clock: the loop owns it, and re-running on each frame would restart it.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [playing, end]);

	// The nerves are a pure function of (fire times, replay clock): pause and seek need no other state.
	useEffect(() => { nerveBus.set(clock === null ? null : { pulses: activePulses(timeline.pulses, clock), now: clock }); }, [clock, timeline]);
	const focus = hover ?? selected;
	useEffect(() => {
		const b = focus ? batches.find((x) => x.id === focus) : undefined;
		replayBus.set(b ? setOfBatch(b) : null);
	}, [batches, focus]);
	useEffect(() => () => { nerveBus.set(null); replayBus.set(null); }, []);

	if (q.error && !q.data) return <ErrorState message="Couldn't load the KB changes" detail={q.error.message} onRetry={() => { void q.refresh(); }} />;
	if (!q.data) return <LoadingState label="Loading KB changes…" />;
	if (batches.length === 0) return <EmptyState title="No changes in the last 24 hours" hint="Filings show here as the wolves write." />;

	const total = batches.reduce((n, b) => n + b.changes.length, 0);
	const maxSize = Math.max(...batches.map((b) => b.changes.length));
	const pos = (b: Batch): number => ((timeline.fireOf.get(b.id) ?? 0) / end) * 100;
	const clockLabel = hhmm(now - WINDOW_MS + (Math.min(C, REPLAY_TOTAL_MS) / REPLAY_TOTAL_MS) * WINDOW_MS);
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
						<button key={b.id} type="button" aria-label={`${b.kind} at ${hhmm(b.at)}, ${b.changes.length} changes`} onClick={() => fire(b.id)}
							className="group absolute bottom-3 top-0 flex w-11 -translate-x-1/2 items-end justify-center" style={{ left: `${pos(b)}%` }}>
							<span aria-hidden className="block w-1.5 rounded-sm bg-primary/70 group-hover:bg-primary" style={{ height: `${20 + (b.changes.length / maxSize) * 80}%` }} />
						</button>
					))}
					<input type="range" aria-label="Playhead" min={0} max={end} step={100} value={C} onChange={(e) => { const v = Number(e.target.value); const snap = [...timeline.fireOf.values()].find((f) => Math.abs(f - v) <= SNAP_MS); if (snap !== undefined) { setClock(snap); setPlaying(true); } else { setPlaying(false); setClock(v >= end ? null : v); } }} className="absolute inset-x-0 bottom-0 h-6 w-full cursor-pointer" />
				</div>
			</div>
			<div className="flex justify-between text-[11px] text-muted-foreground"><span>-24h</span><span>{clock === null ? "now" : clockLabel}</span></div>
			<ul className="flex flex-col gap-1.5" aria-label="Batches">
				{batches.map((b) => <BatchRow key={b.id} b={b} more={timeline.moreOf.get(b.id) ?? 0} selected={selected === b.id} expanded={open === b.id} onHover={(on) => setHover(on ? b.id : null)} onSelect={() => { setSelected((s) => (s === b.id ? null : b.id)); fire(b.id); }} onExpand={() => setOpen((o) => (o === b.id ? null : b.id))} />)}
			</ul>
		</div>
	);
}

function BatchRow({ b, more, selected, expanded, onHover, onSelect, onExpand }: { b: Batch; more: number; selected: boolean; expanded: boolean; onHover: (on: boolean) => void; onSelect: () => void; onExpand: () => void }): ReactNode {
	const Chev = expanded ? ChevronDown : ChevronRight;
	return (
		<li className={`rounded-md border ${selected ? "border-primary bg-primary/10" : "border-border"}`} onMouseEnter={() => onHover(true)} onMouseLeave={() => onHover(false)}>
			<div className="flex items-stretch">
				<button type="button" onClick={onSelect} aria-pressed={selected} className="min-h-11 min-w-0 flex-1 px-2 py-1 text-left text-sm outline-none focus-visible:border-ring">
					<span className="font-medium">{hhmm(b.at)}</span> <span className="text-muted-foreground">{b.kind}</span>
					<span className="block truncate text-xs text-muted-foreground">{countText(b.counts)}{more > 0 ? ` · +${more} more` : ""}{b.domains.length ? ` · ${b.domains.join(", ")}` : ""}</span>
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

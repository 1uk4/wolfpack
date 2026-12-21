"use client";
// The Knowledge tab of the graph page's dock: a 24h timeline scrubber (A) over a newest-first batch list (B). Playing fires each batch's paths through the live KB nerve draw
// on a replay clock (replay bus); only a hovered or selected batch is highlighted statically.
import { ChevronDown, ChevronRight, Pause, Play } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { EmptyState, ErrorState, LoadingState } from "../../../shared/ui/states";
import { useGraph, useKbChanges } from "../hooks";
import { enrichChanges, groupBatches, setOfBatch, type Batch } from "../model/kb-replay";
import { activePulses, firingAt, realTimeAt, snapFire, timelineOf } from "../model/kb-replay-fire";
import { openGraphItem } from "../model/open-graph-item";
import { nerveBus, replayBus } from "../model/replay-bus";

const hhmm = (t: number): string => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const countText = (c: Record<string, number>): string => Object.entries(c).map(([k, n]) => `${n} ${k}`).join(" · ");

export function KbReplayer(): ReactNode {
	const graph = useGraph();
	const q = useKbChanges();
	// `now` is frozen for the replay: taken when the data loads (and not while playing), so the timeline never shifts under the clock.
	const [now, setNow] = useState(() => Date.now());
	const playingRef = useRef(false);
	useEffect(() => { if (q.data && !playingRef.current) setNow(Date.now()); }, [q.data]);
	// A panel left open and paused would show a stale window: refresh `now` every minute, only while not playing.
	const [playingTick, setPlayingTick] = useState(false);
	useEffect(() => {
		if (playingTick) return;
		const id = setInterval(() => setNow(Date.now()), 60_000);
		return () => clearInterval(id);
	}, [playingTick]);
	const batches = useMemo(() => groupBatches(enrichChanges(q.data ?? [], graph.data?.kb.nodes ?? [], graph.data?.kb.edges ?? []), now), [q.data, graph.data?.kb, now]);
	// Replay clock (ms, 0..end): the 24h window compressed, batches in time order, each fired no earlier than the previous one's nerve is over. null: idle, nothing fires.
	const timeline = useMemo(() => timelineOf(batches, now), [batches, now]);
	const { end } = timeline;
	const [clock, setClock] = useState<number | null>(null);
	const clockRef = useRef<number | null>(null);
	const [playing, setPlaying] = useState(false);
	playingRef.current = playing;
	if (playingTick !== playing) setPlayingTick(playing);
	// Bumped on every seek, so the play loop restarts from the new clock.
	const [seek, setSeek] = useState(0);
	const [hover, setHover] = useState<string | null>(null);
	const [selected, setSelected] = useState<string | null>(null);
	const [open, setOpen] = useState<string | null>(null);
	const C = clock ?? end;
	const seekTo = useCallback((c: number | null, play: boolean): void => { clockRef.current = c; setClock(c); setPlaying(play); setSeek((n) => n + 1); }, []);
	const byId = useMemo(() => new Map(timeline.list.map((b) => [b.id, b])), [timeline]);
	const fire = (id: string): void => { const f = byId.get(id)?.fire; if (f !== undefined) seekTo(f, true); };
	const fireRef = useRef(fire);
	fireRef.current = fire;
	const onHover = useCallback((id: string, on: boolean) => setHover(on ? id : null), []);
	const onSelect = useCallback((id: string) => { setSelected((s) => (s === id ? null : id)); fireRef.current(id); }, []);
	const onExpand = useCallback((id: string) => setOpen((o) => (o === id ? null : id)), []);

	// The loop owns the clock between seeks; a seek or a change of `end` restarts it from where the clock stands (no jump).
	useEffect(() => {
		if (!playing) return;
		const c0 = clockRef.current;
		const start = c0 === null || c0 >= end ? 0 : c0;
		const t0 = performance.now();
		let raf = 0;
		const step = (): void => {
			const c = start + (performance.now() - t0);
			if (c >= end) { clockRef.current = null; setPlaying(false); setClock(null); } else { clockRef.current = c; setClock(c); raf = requestAnimationFrame(step); }
		};
		raf = requestAnimationFrame(step);
		return () => cancelAnimationFrame(raf);
	}, [playing, seek, end]);

	// The nerves are a pure function of (fire times, replay clock): pause and seek need no other state.
	useEffect(() => { nerveBus.set(clock === null ? null : { pulses: activePulses(timeline.pulses, clock), now: clock, playing }); }, [clock, timeline, playing]);
	const focus = hover ?? selected;
	useEffect(() => {
		const b = focus ? batches.find((x) => x.id === focus) : undefined;
		replayBus.set(b ? setOfBatch(b) : null);
	}, [batches, focus]);
	useEffect(() => () => { nerveBus.set(null); replayBus.set(null); }, []);
	const firing = firingAt(timeline, clock);

	if (q.error && !q.data) return <ErrorState message="Couldn't load the KB changes" detail={q.error.message} onRetry={() => { void q.refresh(); }} />;
	if (!q.data) return <LoadingState label="Loading KB changes…" />;
	if (batches.length === 0) return <EmptyState title="No changes in the last 24 hours" hint="Filings show here as the wolves write." />;

	const total = batches.reduce((n, b) => n + b.changes.length, 0);
	const maxSize = Math.max(...batches.map((b) => b.changes.length));
	const pos = (id: string): number => ((byId.get(id)?.fire ?? 0) / end) * 100;
	const clockLabel = hhmm(realTimeAt(timeline, C, now));
	return (
		<div className="flex min-w-0 flex-col gap-3">
			{q.failed.length > 0 && (
				<p className="flex items-center gap-2 text-xs text-destructive">Couldn't load {q.failed.join(", ")}.
					<button type="button" onClick={() => { void q.refresh(); }} className="inline-flex min-h-11 items-center underline">Retry</button>
				</p>
			)}
			<p className="text-xs text-muted-foreground">Last 24h ·{q.allDomains ? "" : " wolfpack only for now ·"} {batches.length} {batches.length === 1 ? "batch" : "batches"} · {total} {total === 1 ? "change" : "changes"}</p>
			<div className="flex items-center gap-2">
				<button type="button" aria-label={playing ? "Pause" : "Play"} onClick={() => (playing ? setPlaying(false) : seekTo(clock, true))} className="inline-flex size-11 shrink-0 items-center justify-center rounded-md border border-border hover:bg-foreground/10">
					{playing ? <Pause className="size-4" aria-hidden /> : <Play className="size-4" aria-hidden />}
				</button>
				<div className="relative h-11 min-w-0 flex-1">
					{batches.map((b) => (
						<button key={b.id} type="button" aria-label={`${b.kind} at ${hhmm(b.at)}, ${b.changes.length} changes`} onClick={() => fire(b.id)}
							className="group absolute bottom-3 top-0 flex w-11 -translate-x-1/2 items-end justify-center" style={{ left: `${pos(b.id)}%` }}>
							<span aria-hidden className="block w-1.5 rounded-sm bg-primary/70 group-hover:bg-primary" style={{ height: `${20 + (b.changes.length / maxSize) * 80}%` }} />
						</button>
					))}
					<input type="range" aria-label="Playhead" min={0} max={end} step={100} value={C} onChange={(e) => { const v = Number(e.target.value); const snap = snapFire(timeline, v); if (snap !== undefined) seekTo(snap, true); else seekTo(v >= end ? null : v, false); }} className="absolute inset-x-0 bottom-0 h-6 w-full cursor-pointer" />
				</div>
			</div>
			<div className="flex justify-between text-[11px] text-muted-foreground"><span>-24h</span><span>{clock === null ? "now" : clockLabel}</span></div>
			<ul className="flex flex-col gap-1.5" aria-label="Batches">
				{batches.map((b) => <BatchRow key={b.id} b={b} more={byId.get(b.id)?.more ?? 0} firing={firing === b.id} selected={selected === b.id} expanded={open === b.id} onHover={onHover} onSelect={onSelect} onExpand={onExpand} />)}
			</ul>
		</div>
	);
}

const BatchRow = memo(function BatchRow({ b, more, firing, selected, expanded, onHover, onSelect, onExpand }: { b: Batch; more: number; firing: boolean; selected: boolean; expanded: boolean; onHover: (id: string, on: boolean) => void; onSelect: (id: string) => void; onExpand: (id: string) => void }): ReactNode {
	const Chev = expanded ? ChevronDown : ChevronRight;
	return (
		<li className={`rounded-md border ${selected || firing ? "border-primary bg-primary/10" : "border-border"}`} onMouseEnter={() => onHover(b.id, true)} onMouseLeave={() => onHover(b.id, false)}>
			<div className="flex items-stretch">
				<button type="button" onClick={() => onSelect(b.id)} aria-pressed={selected} className="min-h-11 min-w-0 flex-1 px-2 py-1 text-left text-sm outline-none focus-visible:border-ring">
					<span className="font-medium">{hhmm(b.at)}</span> <span className="text-muted-foreground">{b.kind}</span>
					<span className="block truncate text-xs text-muted-foreground">{countText(b.counts)}{more > 0 ? ` · +${more} more` : ""}{b.domains.length ? ` · ${b.domains.join(", ")}` : ""}</span>
				</button>
				<button type="button" aria-label={expanded ? "Hide entries" : "Show entries"} aria-expanded={expanded} onClick={() => onExpand(b.id)} className="inline-flex size-11 shrink-0 items-center justify-center hover:bg-foreground/10"><Chev className="size-4" aria-hidden /></button>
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
});

"use client";

/**
 * ActivityPanel (graph.overlay slot; ported from the graph's ActivityFeed, work-wolfpack-TVKc9Td): a narrow translucent feed at the bottom-left of
 * the graph, one short line per live event.
 *   - tabs All / KB / Memory; the Memory tab adds the curator line, one pool bar per wolf and the stuck-saves warning;
 *   - newest at the bottom, the list scrolls through the last ~50 lines; hover (tap on phone) rings the matching node through the host;
 *   - click flies the camera to a filed entry and opens the line's thread;
 *   - on a phone it is a bottom sheet that ends above the chat icon; a highlight pinned by a tap clears after 3 s;
 *   - `private` shows only "<wolf> · <verb>".
 * The relative times re-render on a 15 s timer, never per frame. Memory data: events plus ONE initial read (useMemoryReads).
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ActivityIcon, InboxIcon, XIcon } from "lucide-react";
import { useRuntime } from "../../../shared/app/app";
import { goTo, useHashQuery } from "../../../shared/shell/route-seam";
import type { GraphSlotHost } from "../../../shared/manifest";
import { activityPanelBox, replayTargetIds } from "../../../shared/activity-feed/activity-panel";
import { relativeTime, wolfColor, type FeedLine } from "../../../shared/activity-feed/feed";
import { curatorCounts, curatorText, formatPool, memoryRows, pendingNotice, poolBars, tabItems, tabsFor, type ActivityTab, type MemoryRow } from "../../../shared/activity-feed/memory-tab";
import { useLiveActivity, useMemoryReads, panelStore, tabOf } from "../api";
import { useMemoryLoaders, usePresenceLoader } from "../hooks";
import { curatorPending } from "../model/curator-pending";

const TAB_LABEL: Record<ActivityTab, string> = { all: "All", kb: "KB", memory: "Memory" };
const VISIBLE = 8;
const TOUCH_CLEAR_MS = 3000;

const reducedMotion = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const phoneNow = () => typeof window !== "undefined" && ((typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches) || window.innerWidth < 700);

/** True on a phone (coarse pointer or a narrow screen); follows the screen. */
function usePhone(): boolean {
	return useSyncExternalStore(
		(fn) => { window.addEventListener("resize", fn); return () => window.removeEventListener("resize", fn); },
		phoneNow,
		() => false,
	);
}

/** The thread a line opens: the Threads page's own address (pinned against the thread manifest in tests/systems/activity/panel-links.test.ts). */
export const threadHash = (threadId: string): string => `#/threads?id=${encodeURIComponent(threadId)}`;

/** `#/graph?activity=kb` (the old /kb-activity redirect target) opens the panel on the KB tab. */
export function activityParam(hash: string): string | null {
	const q = hash.indexOf("?");
	return q < 0 ? null : new URLSearchParams(hash.slice(q + 1)).get("activity");
}

export function ActivityPanel({ host }: { host: GraphSlotHost }) {
	const loadPresence = usePresenceLoader();
	const memoryLoaders = useMemoryLoaders();
	const store = panelStore();
	const panel = useSyncExternalStore(store.subscribe, store.get, store.get);
	const phone = usePhone();
	const priv = host.settings.privateView;
	const memoryOn = host.settings.live.memory;
	const { lines, memory, pool } = useLiveActivity(loadPresence, { privateView: priv });
	const tab = tabOf(panel, memoryOn);
	const rows = useMemo(() => memoryRows(memory), [memory]);
	const bars = useMemo(() => poolBars(memory, pool), [memory, pool]);
	const wolfNames = useMemo(() => [...new Set([...host.wolves, ...Object.keys(bars)])].sort(), [host.wolves, bars]);
	const reads = useMemoryReads(memoryLoaders, wolfNames, memoryOn && tab === "memory" && panel.open);
	const [now, setNow] = useState(() => Date.now());
	const [active, setActive] = useState<string | null>(null);
	const listRef = useRef<HTMLDivElement | null>(null);

	const activityQuery = useHashQuery();
	useEffect(() => { store.init(); }, [store]);

	// `?activity=kb`: open on the KB tab.
	useEffect(() => {
		const p = activityQuery.get("activity");
		if (p === null) return;
		if (p === "kb") store.setTab("kb");
		store.toggle(true);
	}, [store, activityQuery]);

	useEffect(() => { store.sync(lines.map((l) => l.time)); }, [store, panel.ready, panel.open, lines]);

	useEffect(() => {
		const t = setInterval(() => setNow(Date.now()), 15_000);
		return () => clearInterval(t);
	}, []);

	const items = useMemo(() => tabItems(tab, lines, rows, memoryOn), [tab, lines, rows, memoryOn]);
	// A memory row is drawn as a feed line; its map focus (wolf, entry) goes through the host highlight.
	const memFocus = useRef(new Map<string, MemoryRow["focus"]>());
	const shown: FeedLine[] = items.slice(-50).map((it) => {
		if (it.kind === "line") return it.line;
		memFocus.current.set(it.key, it.row.focus);
		const wolf = it.row.wolf ?? "wolf";
		return { key: it.key, wolf, color: wolfColor(wolf), text: it.row.wolf && !it.row.text.startsWith(wolf) ? `${wolf} · ${it.row.text}` : it.row.text, time: it.row.at, tone: "normal" };
	});

	// Newest at the bottom: keep the list scrolled down.
	useEffect(() => {
		const el = listRef.current;
		if (el) el.scrollTop = el.scrollHeight;
	}, [shown.length, panel.open, tab]);

	const highlight = host.highlight;
	useEffect(() => () => highlight(null), [highlight]);

	// Touch has no leave: a highlight pinned by a tap clears after about 3 s or on the next press, so it can never keep the graph animating.
	const lastPointer = useRef("mouse");
	const pinnedByTouch = useRef(false);
	useEffect(() => {
		if (active === null || !pinnedByTouch.current) return;
		const clear = () => { pinnedByTouch.current = false; setActive(null); highlight(null); };
		const timer = setTimeout(clear, TOUCH_CLEAR_MS);
		// Deferred one tick so the press that pinned it does not clear it.
		const arm = setTimeout(() => window.addEventListener("pointerdown", clear, { once: true, capture: true }), 0);
		return () => { clearTimeout(timer); clearTimeout(arm); window.removeEventListener("pointerdown", clear, true); };
	}, [active, highlight]);

	const pickTab = (t: ActivityTab) => { store.setTab(t); highlight(null); };
	const close = () => { highlight(null); store.toggle(false); };

	const enter = (l: FeedLine) => {
		pinnedByTouch.current = lastPointer.current === "touch";
		setActive(l.key);
		const mf = memFocus.current.get(l.key);
		if (mf) return void highlight({ ...(mf.target ? { target: mf.target } : {}), ...(!mf.target && mf.wolf ? { wolf: mf.wolf } : {}) });
		highlight({ nodeId: l.nodeId, target: l.target, wolf: l.target || l.nodeId ? undefined : l.wolf === "you" ? undefined : l.wolf });
	};
	const leave = () => { setActive(null); highlight(null); };
	const open = (l: FeedLine) => {
		// Replay: fly the camera to the filed entry (else its deepest section on the map, else the domain) and ring its tree path.
		if (l.target?.kind === "kb-entry") {
			const path = memFocus.current.get(l.key)?.sectionPath;
			const cands = [`ent:${l.target.id}`, ...(path ?? []).map((s) => `sec:${s}`), ...(l.target.domain ? [`dom:${l.target.domain}`] : [])];
			const ids = replayTargetIds(host.nodesOnMap(cands), l.target, path);
			if (ids.length > 0) host.flyTo(ids, !reducedMotion());
		}
		if (l.thread) goTo(threadHash(l.thread.threadId));
	};
	// Row handlers go through a ref so memoised rows keep a stable prop and skip re-rendering on every feed update.
	const handlersRef = useRef({ enter, leave, open, pointer: (t: string) => void (lastPointer.current = t) });
	handlersRef.current = { enter, leave, open, pointer: (t: string) => void (lastPointer.current = t) };

	// The toolbar's Activity button opens it; closed, nothing is drawn.
	if (!panel.ready || !panel.open) return null;
	const motion = reducedMotion() ? "" : "transition-[opacity,transform] duration-200 ease-[cubic-bezier(.34,1.56,.64,1)]";
	const box = activityPanelBox(phone);
	const sheet = box.kind === "sheet";
	const tap = sheet ? "min-h-11 min-w-11 justify-center" : "";
	const tabs = tabsFor(memoryOn);
	const curator = tab === "memory" && reads.queue ? curatorText(curatorCounts(curatorPending(reads.queue.queued, reads.queue.readAt, memory), memory)) : null;

	return (
		<div style={{ bottom: `calc(${box.bottom})` }} className={`pointer-events-none absolute z-[6] max-h-full ${sheet ? "inset-x-2" : "left-3 w-[280px] max-w-[calc(100%-1.5rem)]"}`}>
			<div role={sheet ? "dialog" : undefined} aria-label={sheet ? "Activity" : undefined} className={`pointer-events-auto flex max-h-full flex-col overflow-hidden border border-border/50 bg-background/70 shadow-sm backdrop-blur-md ${sheet ? "rounded-[14px]" : "rounded-[12px]"} ${motion}`}>
				{sheet && (
					<button type="button" aria-label="Close activity" onClick={close} className="flex h-6 w-full items-center justify-center">
						<span className="h-1 w-9 rounded-full bg-muted-foreground/40" />
					</button>
				)}
				<div className={`flex items-center justify-between px-2.5 text-[11px] text-muted-foreground ${sheet ? "text-[13px]" : "pt-1.5"}`}>
					<span className="inline-flex items-center gap-1" role="tablist" aria-label="Activity">
						<ActivityIcon className="mr-0.5 size-3.5" aria-hidden />
						{tabs.map((t) => (
							<button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => pickTab(t)} className={`inline-flex items-center rounded px-1.5 py-0.5 ${tap} ${tab === t ? "bg-muted text-foreground font-medium" : "text-muted-foreground hover:text-foreground"}`}>{TAB_LABEL[t]}</button>
						))}
					</span>
					<button type="button" aria-label="Close activity" title="Close" onClick={close} className={`inline-flex items-center rounded p-0.5 hover:text-foreground ${tap}`}>
						<XIcon className="size-3.5" aria-hidden />
					</button>
				</div>
				{curator && (
					<div className="flex items-center gap-1.5 px-2.5 pt-1.5 text-[11px] leading-4 text-muted-foreground">
						<InboxIcon className="size-3 shrink-0" aria-hidden />
						<span className="truncate tabular-nums">{curator}</span>
					</div>
				)}
				{memoryOn && tab === "memory" && wolfNames.length > 0 && (
					<div className="space-y-1 px-2.5 pt-1.5">
						{wolfNames.map((w) => {
							const bar = bars[w];
							const warn = pendingNotice(reads.pending[w]);
							return (
								<div key={w} className="text-[11px] leading-4">
									<div className="flex items-center gap-2">
										<span className="w-14 shrink-0 truncate text-foreground">{w}</span>
										<span className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-muted/60">
											<span className="block h-full rounded-full" style={{ width: `${bar ? Math.min(100, ((bar.count ?? 0) / Math.max(1, bar.capacity)) * 100) : 0}%`, background: wolfColor(w) }} />
										</span>
										<span className="shrink-0 tabular-nums text-muted-foreground">{formatPool(bar)}</span>
									</div>
									{warn && <div title={warn.title} className="truncate pl-16 text-amber-500">{warn.text}</div>}
								</div>
							);
						})}
					</div>
				)}
				<div ref={listRef} className={`min-h-0 overflow-y-auto px-1.5 pb-1.5 pt-1 ${sheet ? "max-h-[40vh]" : "max-h-[168px]"}`} onMouseLeave={leave}>
					{shown.length === 0 && <div className="px-1.5 py-1 text-[12px] text-muted-foreground">Quiet</div>}
					{shown.map((l, i) => {
						const fromEnd = shown.length - 1 - i;
						const fade = fromEnd >= VISIBLE ? 0.35 : 1 - Math.max(0, fromEnd - 3) * 0.14;
						return <FeedRow key={l.key} l={l} opacity={active === l.key ? 1 : fade} on={active === l.key} rel={relativeTime(now, l.time)} motion={motion} tall={sheet} handlers={handlersRef} />;
					})}
				</div>
			</div>
		</div>
	);
}

interface RowHandlers { enter(l: FeedLine): void; leave(): void; open(l: FeedLine): void; pointer(type: string): void }

/** One feed line, memoised by its key and primitive props: a new event re-renders only the rows that changed. */
const FeedRow = memo(function FeedRow({ l, opacity, on, rel, motion, tall, handlers }: { l: FeedLine; opacity: number; on: boolean; rel: string; motion: string; tall: boolean; handlers: { current: RowHandlers } }) {
	const clickable = !!l.thread || l.target?.kind === "kb-entry";
	const amber = l.tone === "amber";
	return (
		<div
			role={clickable ? "button" : undefined}
			tabIndex={clickable ? 0 : undefined}
			onPointerDown={(e) => handlers.current.pointer(e.pointerType)}
			onMouseEnter={() => handlers.current.enter(l)}
			onClick={() => { handlers.current.enter(l); handlers.current.open(l); }}
			onKeyDown={(e) => { if (e.key === "Enter") handlers.current.open(l); }}
			style={{ opacity }}
			className={`flex items-center gap-2 rounded-md px-1.5 py-[3px] ${tall ? "min-h-11" : ""} text-[12px] leading-4 ${clickable ? "cursor-pointer" : ""} ${on ? "bg-muted/60" : ""} ${motion}`}
		>
			<span className="size-1.5 shrink-0 rounded-full" style={{ background: amber ? "#f59e0b" : l.color }} />
			<span className={`min-w-0 flex-1 truncate ${amber ? "text-amber-500" : "text-foreground"}`}>{l.text}</span>
			<span className="shrink-0 text-[10px] tabular-nums text-muted-foreground/70">{rel}</span>
		</div>
	);
}, (a, b) => a.l.key === b.l.key && a.l.text === b.l.text && a.l.time === b.l.time && a.l.tone === b.l.tone && a.opacity === b.opacity && a.on === b.on && a.rel === b.rel && a.motion === b.motion && a.tall === b.tall);

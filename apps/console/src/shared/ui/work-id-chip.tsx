"use client";
// A work id as a compact chip (the short id). Hover (small delay), keyboard focus or a tap opens a card with the item's facts and an Open link.
// Ported from the old console's work-id-chip (wolfpack-written): the hover and open rules are kept; the data fetch and the router are not.
// The chip knows neither the SDK nor the Work system: the caller passes `href` (the Work manifest's `links.item(id)`) and `load` (a lookup, see
// `useWorkFacts` in shared/app). A full id that is not a work id (a branch name) renders as plain text.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { isFullWorkId, shortWorkId, workIdDomain } from "./work-id";

export interface WorkFacts {
	title: string;
	kind: string;
	stage: string;
	workspace?: string;
	assignee?: string;
}

/** `null`: the hub does not know the id. A rejection means the lookup failed (offline, refused). */
export type LoadWorkFacts = (id: string) => Promise<WorkFacts | null>;

const HOVER_OPEN_MS = 250;
const HOVER_CLOSE_MS = 150;
const CHIP = "inline-flex min-h-6 items-center rounded bg-neutral-500/15 px-1.5 font-mono text-[0.85em] align-baseline";

type Opened = "hover" | "focus" | "click";
type Lookup = { state: "loading" } | { state: "ok"; facts: WorkFacts } | { state: "unknown" } | { state: "failed"; message: string };

interface ChipSource { href: (id: string) => string; load: LoadWorkFacts }
const ChipContext = createContext<ChipSource | null>(null);

/** Supplies the link and the lookup to every chip below that has no props of its own. The app shell mounts it once (Work's `links.item`, `useWorkFacts`). */
export function WorkChipProvider({ href, load, children }: ChipSource & { children: ReactNode }): ReactNode {
	return <ChipContext.Provider value={{ href, load }}>{children}</ChipContext.Provider>;
}

export interface WorkIdChipProps {
	id: string;
	/** Where Open goes. Without it the provider's `href(id)` is used. */
	href?: string;
	/** The facts lookup. Without it the provider's is used. */
	load?: LoadWorkFacts;
	/** Only the short id: no link, no card. For a chip inside a button or a link. */
	inert?: boolean;
	className?: string;
}

/** A work id as a chip. With no link or lookup (no props, no provider) or `inert` it is the plain short id. */
export function WorkIdChip({ id, href, load, inert, className }: WorkIdChipProps): ReactNode {
	const ctx = useContext(ChipContext);
	const link = href ?? ctx?.href(id);
	const lookup = load ?? ctx?.load;
	if (!isFullWorkId(id)) return <span>{id}</span>;
	if (inert || link === undefined || lookup === undefined) return <span data-work-id={id} className={`${CHIP} ${className ?? ""}`.trim()}>{shortWorkId(id)}</span>;
	return <LiveChip id={id} href={link} load={lookup} className={className} />;
}

function LiveChip({ id, href, load, className }: { id: string; href: string; load: LoadWorkFacts; className?: string }): ReactNode {
	const [open, setOpen] = useState(false);
	const how = useRef<Opened>("hover");
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const [lookup, setLookup] = useState<Lookup>({ state: "loading" });
	const loadRef = useRef(load);
	loadRef.current = load;

	const show = useCallback((by: Opened) => {
		clearTimeout(timer.current);
		const rank: Record<Opened, number> = { hover: 0, focus: 1, click: 2 };
		setOpen((was) => {
			if (!was || rank[by] > rank[how.current]) how.current = by;
			return true;
		});
	}, []);
	const hide = useCallback(() => { clearTimeout(timer.current); setOpen(false); }, []);
	const later = useCallback((next: boolean, ms: number) => {
		clearTimeout(timer.current);
		timer.current = setTimeout(() => {
			if (next) show("hover");
			else if (how.current === "hover") setOpen(false);
		}, ms);
	}, [show]);
	useEffect(() => () => clearTimeout(timer.current), []);

	// Lazy: the first open asks, a retry opens it again.
	useEffect(() => {
		if (!open) return;
		let live = true;
		setLookup({ state: "loading" });
		loadRef.current(id).then(
			(facts) => { if (live) setLookup(facts ? { state: "ok", facts } : { state: "unknown" }); },
			(e: unknown) => { if (live) setLookup({ state: "failed", message: e instanceof Error ? e.message : "Could not look this up." }); },
		);
		return () => { live = false; };
	}, [open, id]);

	useEffect(() => {
		if (!open) return;
		const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") hide(); };
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [open, hide]);

	// Touch has no mouse-leave: a tap that lands outside the chip closes the card.
	const wrap = useRef<HTMLSpanElement>(null);
	useEffect(() => {
		if (!open) return;
		const onDown = (e: Event) => { if (!wrap.current?.contains(e.target as Node | null)) hide(); };
		document.addEventListener("pointerdown", onDown);
		return () => document.removeEventListener("pointerdown", onDown);
	}, [open, hide]);

	// On a phone the card can run past the right edge: when it does, it opens leftwards (right-0) instead.
	const card = useRef<HTMLDivElement>(null);
	const [flip, setFlip] = useState(false);
	useEffect(() => {
		if (!open) { setFlip(false); return; }
		const r = card.current?.getBoundingClientRect();
		if (r && !flip && r.right > window.innerWidth - 8) setFlip(true);
	}, [open, lookup, flip]);

	return (
		<span ref={wrap} className="relative inline-block" onMouseEnter={() => later(true, HOVER_OPEN_MS)} onMouseLeave={() => later(false, HOVER_CLOSE_MS)} onBlur={(e) => { if (how.current !== "click" && !e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false); }}>
			<a
				href={href}
				data-work-id={id}
				aria-expanded={open}
				className={`${CHIP} hit-area hover:bg-neutral-500/25 ${className ?? ""}`.trim()}
				onFocus={() => show("focus")}
				onClick={(e) => {
					// The first tap opens the card; the Open link in it (or a second tap) goes to the item.
					if (!open || how.current !== "click") { e.preventDefault(); show("click"); }
				}}
			>
				{shortWorkId(id)}
			</a>
			{open ? (
				<div ref={card} role="dialog" aria-label={`Work item ${id}`} className={`absolute ${flip ? "right-0" : "left-0"} top-full z-40 mt-1 flex w-72 max-w-[calc(100vw-2rem)] flex-col gap-2 rounded-lg border border-neutral-500/30 bg-white p-3 text-sm text-neutral-900 shadow-lg dark:bg-neutral-900 dark:text-neutral-100`}>
					<Card id={id} lookup={lookup} href={href} />
				</div>
			) : null}
		</span>
	);
}

function Card({ id, lookup, href }: { id: string; lookup: Lookup; href: string }): ReactNode {
	if (lookup.state === "loading") return <p className="text-neutral-500">Loading…</p>;
	if (lookup.state === "unknown") return <p className="text-neutral-500">Unknown item <code className="font-mono">{id}</code></p>;
	if (lookup.state === "failed") return <p className="text-neutral-500">Could not look this up: {lookup.message}</p>;
	const f = lookup.facts;
	const fact = (label: string, value: string | undefined): ReactNode => value ? <span data-fact={label}><span className="text-neutral-500">{label} </span>{value}</span> : null;
	return (
		<>
			<p className="font-medium leading-snug">{f.title}</p>
			<p className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
				{fact("kind", f.kind)}
				{fact("stage", f.stage.replace(/_/g, " "))}
				{fact("workspace", f.workspace ?? workIdDomain(id))}
				{fact("assignee", f.assignee)}
			</p>
			<a href={href} className="inline-flex min-h-11 items-center justify-center rounded-md border border-neutral-500/30 px-3 text-sm hover:bg-neutral-500/10">Open</a>
		</>
	);
}

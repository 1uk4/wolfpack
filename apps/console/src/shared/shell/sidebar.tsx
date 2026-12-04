"use client";
// The owner's left sidebar in the new frame (F17e-4): section links from the manifests, the session list grouped by wolf with presence,
// the needs-you bell, a settings entry, and a collapse toggle that is remembered per browser. It is a flex sibling of the pane host, so
// opening it narrows the panes. A click navigates the FOCUSED pane through the pane controller. Data comes only from ./frame-data.
import { PanelLeftClose, PanelLeftOpen, Search, Settings } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { MouseEvent, ReactNode } from "react";
import type { AnyThreadSummary } from "@wolfpack/protocol";
import type { NavEntry, SystemManifest } from "../manifest";
import { useLayout } from "../panes/pane-context";
import { useFramePresence, useFrameThreads, type FrameWolf } from "./frame-data";
import { readSidebarOpen, writeSidebarOpen } from "./sidebar-state";

export interface SidebarNavItem extends NavEntry {
	/** The route path, "/work". */
	path: string;
}

/** The sidebar's section links, in manifest order. */
export function sidebarNav(systems: readonly SystemManifest[]): SidebarNavItem[] {
	return systems.flatMap((s) =>
		s.nav.flatMap((n) => {
			const route = s.routes.find((r) => r.id === n.route);
			return route ? [{ ...n, path: route.path }] : [];
		}),
	);
}

function storage(): Pick<Storage, "getItem" | "setItem"> {
	try {
		return window.localStorage;
	} catch {
		return { getItem: () => null, setItem: () => {} };
	}
}

const THREADS_PATH = "/threads";
const threadRoute = (id: string) => `${THREADS_PATH}?id=${encodeURIComponent(id)}`;

function metaOf(t: AnyThreadSummary): string {
	if (t.parentThreadId !== undefined) return t.agent ?? "agent";
	if (t.status === "needs-you") return "needs you";
	if (t.status === "busy") return "Working…";
	if (t.closed) return "closed";
	return t.kind === "home" ? "orchestrator" : "";
}

/** The wolf's liveness beside its group: a dot plus a word, never colour alone. */
function WolfBadge({ wolf }: { wolf: FrameWolf }): ReactNode {
	return (
		<span role="status" aria-label={`${wolf.name}, ${wolf.online ? "online" : "offline"}`} data-testid="wolf-badge" data-online={wolf.online} className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
			<span aria-hidden="true" className={`size-2 rounded-full ${wolf.online ? "bg-emerald-500" : "bg-muted-foreground/40"}`} />
			<span aria-hidden="true">{wolf.online ? "online" : "offline"}</span>
		</span>
	);
}

function Row({ t, active, nested, go }: { t: AnyThreadSummary; active: boolean; nested: boolean; go: (route: string, e: MouseEvent) => void }): ReactNode {
	const route = threadRoute(t.id);
	const meta = metaOf(t);
	const working = t.status === "busy";
	return (
		<a
			href={`#${route}`}
			onClick={(e) => go(route, e)}
			aria-current={active ? "page" : undefined}
			data-testid="session-row"
			className={`relative mb-0.5 flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors hover:bg-accent ${nested ? "ml-4 w-[calc(100%-1rem)] rounded-l-none border-l border-border text-xs" : ""} ${active ? "bg-accent" : ""}`}
		>
			{t.status === "needs-you" && !active ? <span data-testid="needs-you-dot" role="img" aria-label="Needs you" className="size-2 shrink-0 rounded-full bg-primary" /> : null}
			<span className="min-w-0 flex-1">
				<span className="block truncate font-prose">{t.title}</span>
				{meta ? <span data-testid="session-meta" className={`block truncate text-xs ${working ? "text-foreground" : "text-muted-foreground"}`}>{meta}</span> : null}
			</span>
		</a>
	);
}

export function Sidebar({ systems, bell }: { systems: readonly SystemManifest[]; bell?: ReactNode }): ReactNode {
	const { layout, ctl } = useLayout();
	const [open, setOpen] = useState(() => readSidebarOpen(storage()));
	const [query, setQuery] = useState("");
	useEffect(() => writeSidebarOpen(storage(), open), [open]);
	const threads = useFrameThreads().load;
	const presence = useFramePresence().load;
	const nav = useMemo(() => sidebarNav(systems), [systems]);
	const focused = layout.panes[layout.focus]?.route ?? "/";
	const [focusedPath, focusedQuery = ""] = focused.split("?");
	const focusedThread = new URLSearchParams(focusedQuery).get("id");
	const settings = nav.find((n) => n.path === "/settings");
	const sections = nav.filter((n) => n !== settings);

	/** A plain click navigates the focused pane. A modified click (new tab) keeps the browser's own behaviour. */
	const go = (route: string, e: MouseEvent) => {
		if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
		e.preventDefault();
		ctl.navigate(layout.focus, route);
	};

	const wolves = presence.status === "ready" ? presence.data : [];
	const groups = useMemo(() => {
		const all = threads.status === "ready" ? threads.data : [];
		const q = query.trim().toLowerCase();
		const match = (t: AnyThreadSummary) => !q || t.title.toLowerCase().includes(q);
		const tops = all.filter((t) => t.parentThreadId === undefined && !t.archived);
		const byWolf = new Map<string, AnyThreadSummary[]>();
		for (const t of tops) byWolf.set(t.wolf, [...(byWolf.get(t.wolf) ?? []), t]);
		return [...byWolf.entries()].map(([wolf, rows]) => ({
			wolf,
			rows: rows.flatMap((t) => {
				const kids = all.filter((k) => k.parentThreadId === t.id && match(k));
				return match(t) || kids.length > 0 ? [{ t, kids }] : [];
			}),
		})).filter((g) => g.rows.length > 0);
	}, [threads, query]);

	if (!open) {
		return (
			<aside aria-label="Sessions" data-testid="sidebar" data-open="false" className="hidden w-12 shrink-0 flex-col items-center border-r border-border bg-background py-2 md:flex">
				<button type="button" aria-label="Open sidebar" aria-expanded={false} onClick={() => setOpen(true)} className="flex min-h-11 min-w-11 items-center justify-center rounded-md hover:bg-accent">
					<PanelLeftOpen className="size-4" aria-hidden="true" />
				</button>
			</aside>
		);
	}
	return (
		<aside aria-label="Sessions" data-testid="sidebar" data-open="true" className="hidden h-viewport w-72 shrink-0 flex-col border-r border-border bg-background md:sticky md:top-0 md:flex md:self-start">
			<div className="flex items-center justify-between px-4 py-3">
				<span className="text-sm font-medium">Wolfpack</span>
				<button type="button" aria-label="Close sidebar" aria-expanded onClick={() => setOpen(false)} className="flex min-h-11 min-w-11 items-center justify-center rounded-md hover:bg-accent">
					<PanelLeftClose className="size-4" aria-hidden="true" />
				</button>
			</div>
			<nav aria-label="Sections" className="mx-3 mb-2 flex flex-col gap-1.5">
				{bell}
				{sections.map((n) => (
					<a
						key={n.path}
						href={`#${n.path}`}
						onClick={(e) => go(n.path, e)}
						aria-current={n.path === focusedPath ? "page" : undefined}
						className="flex min-h-11 w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground aria-[current=page]:bg-accent aria-[current=page]:text-foreground"
					>
						<n.icon className="size-3" />
						{n.label}
					</a>
				))}
			</nav>
			<div className="mx-3 mb-2 flex items-center gap-2">
				<span className="text-xs uppercase tracking-widest text-muted-foreground/70">Sessions</span>
				<span className="relative flex-1">
					<input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search…" aria-label="Search sessions" data-testid="session-search" className="h-6 w-full rounded-sm border border-border bg-background pl-6 text-xs placeholder:text-muted-foreground/60" />
					<Search aria-hidden="true" className="pointer-events-none absolute left-1.5 top-1/2 size-3 -translate-y-1/2 text-muted-foreground/70" />
				</span>
			</div>
			<div className="flex-1 overflow-y-auto p-2">
				{threads.status === "loading" || threads.status === "idle" ? (
					<p className="px-2 py-4 text-sm text-muted-foreground">Loading…</p>
				) : threads.status === "error" ? (
					<p role="alert" className="px-2 py-4 text-sm text-red-600 dark:text-red-400">{threads.message}</p>
				) : groups.length === 0 ? (
					<p className="px-2 py-4 text-sm text-muted-foreground">{query.trim() ? "No sessions match." : "No sessions yet."}</p>
				) : (
					groups.map((g) => {
						const wolf = wolves.find((w) => w.name === g.wolf);
						return (
							<section key={g.wolf} aria-label={g.wolf}>
								<div className="flex items-center justify-between px-3 py-1 text-xs uppercase tracking-widest text-muted-foreground/70">
									<span className="truncate">{g.wolf}</span>
									{wolf ? <WolfBadge wolf={wolf} /> : null}
								</div>
								{g.rows.map(({ t, kids }) => (
									<div key={t.id}>
										<Row t={t} nested={false} active={focusedPath === THREADS_PATH && focusedThread === t.id} go={go} />
										{kids.map((k) => <Row key={k.id} t={k} nested active={focusedPath === THREADS_PATH && focusedThread === k.id} go={go} />)}
									</div>
								))}
							</section>
						);
					})
				)}
			</div>
			{settings ? (
				<div className="px-3 pb-3 pt-1">
					<a href={`#${settings.path}`} onClick={(e) => go(settings.path, e)} aria-current={settings.path === focusedPath ? "page" : undefined} className="flex min-h-11 w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground aria-[current=page]:bg-accent aria-[current=page]:text-foreground">
						<Settings className="size-3" aria-hidden="true" />
						{settings.label}
					</a>
				</div>
			) : null}
		</aside>
	);
}

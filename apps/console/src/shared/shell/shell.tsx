"use client";
import { Menu } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { NavEntry, SystemManifest } from "../manifest";
import { EmptyPage } from "../ui/empty-page";
import { nextMoreOpen, type MoreEvent } from "./more-sheet";
import { applyOldLocation, useRoute } from "./route-seam";

interface NavItem extends NavEntry {
	href: string;
	path: string;
}

function navItems(systems: readonly SystemManifest[]): NavItem[] {
	return systems.flatMap((s) =>
		s.nav.flatMap((n) => {
			const route = s.routes.find((r) => r.id === n.route);
			return route ? [{ ...n, href: `#${route.path}`, path: route.path }] : [];
		}),
	);
}

const link =
	"flex min-h-11 min-w-11 items-center gap-2 rounded-md px-3 text-sm hover:bg-neutral-500/10 aria-[current=page]:bg-neutral-500/15 aria-[current=page]:font-medium";
const barLink = `${link} flex-1 flex-col justify-center gap-0 text-xs`;

function Page({ systems, pair }: { systems: readonly SystemManifest[]; pair?: ReactNode }) {
	const found = useRoute(systems);
	if (found.kind === "route") {
		const View = found.route.view;
		return View ? <View /> : <EmptyPage title={found.route.title} />;
	}
	if (found.kind === "pair") return pair ?? <EmptyPage title="Pair this browser" />;
	if (found.kind === "not-found") return <EmptyPage title="Page not found" note={`Nothing lives at #${found.path}.`} />;
	return <EmptyPage title="Wolfpack Console" note="Pick a section." />;
}

/** True from the `md` breakpoint (768px) up. False until known (no matchMedia: server, tests), which is the phone layout. */
function useDesktop(): boolean {
	const [desktop, setDesktop] = useState(false);
	useEffect(() => {
		if (typeof window.matchMedia !== "function") return;
		const mq = window.matchMedia("(min-width: 768px)");
		const on = () => setDesktop(mq.matches);
		on();
		mq.addEventListener("change", on);
		return () => mq.removeEventListener("change", on);
	}, []);
	return desktop;
}

/**
 * The shell: desktop sidebar and phone bottom bar, both built from the manifests. Pages are empty until F17.
 * `bell` is the needs-you bell. It is rendered ONCE, in a row that already exists, so it costs no page height: the top of the sidebar on desktop,
 * a bottom-bar item beside More on a phone. (Two copies, one hidden by CSS, would fetch and notify twice.)
 */
export function Shell({ systems, banner, pair, bell }: { systems: readonly SystemManifest[]; /** The connection banner: pinned at the top of the content area. */ banner?: ReactNode; /** The pair page body. */ pair?: ReactNode; /** The needs-you bell, for the sidebar (`side`) or the phone bar (`bar`). Not shown on the pair page. */ bell?: (variant: "bar" | "side") => ReactNode }): ReactNode {
	const resolved = useRoute(systems);
	const desktop = useDesktop();
	const showBell = bell && resolved.kind !== "pair";
	const path = resolved.kind === "route" ? resolved.route.path : "";
	useEffect(() => {
		applyOldLocation();
	}, []);
	const [more, setMore] = useState(false);
	const send = useCallback((e: MoreEvent) => setMore((o) => nextMoreOpen(o, e)), []);
	const sheet = useRef<HTMLDivElement>(null);
	const moreButton = useRef<HTMLButtonElement>(null);
	const wasOpen = useRef(false);
	useEffect(() => {
		if (more) sheet.current?.focus();
		else if (wasOpen.current) moreButton.current?.focus();
		wasOpen.current = more;
	}, [more]);
	useEffect(() => {
		if (!more) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") send("escape");
		};
		const onHash = () => send("navigate");
		window.addEventListener("keydown", onKey);
		window.addEventListener("hashchange", onHash);
		return () => {
			window.removeEventListener("keydown", onKey);
			window.removeEventListener("hashchange", onHash);
		};
	}, [more, send]);
	const items = navItems(systems);
	const bar = items.filter((i) => i.phone === "bar");
	const rest = items.filter((i) => i.phone !== "bar");
	const current = (i: NavItem) => (i.path === path ? "page" : undefined);
	return (
		<div className="flex min-h-full flex-col md:flex-row">
			<nav
				aria-label="Sections"
				style={{ paddingTop: "max(0.5rem, var(--safe-top))", paddingBottom: "max(0.5rem, var(--safe-bottom))", paddingLeft: "max(0.5rem, var(--safe-left))", paddingRight: "0.5rem" }}
				className="hidden w-56 shrink-0 flex-col gap-1 overflow-y-auto border-r border-neutral-500/20 md:sticky md:top-0 md:flex md:h-viewport md:self-start"
			>
				{showBell && desktop ? bell("side") : null}
				{items.map((i) => (
					<a key={i.href} href={i.href} aria-current={current(i)} className={link}>
						<i.icon className="size-4" />
						{i.label}
					</a>
				))}
			</nav>
			<main className="relative min-w-0 flex-1 md:pb-0!" style={{ paddingBottom: "calc(4rem + var(--safe-bottom))" }}>
				{banner}
				<Page systems={systems} pair={pair} />
			</main>
			{more && (
				<>
					<div aria-hidden="true" className="fixed inset-0 z-10 md:hidden" onClick={() => send("outside")} />
					<div
						ref={sheet}
						role="dialog"
						aria-modal="true"
						aria-label="More"
						tabIndex={-1}
						style={{ bottom: "calc(3.5rem + var(--safe-bottom))", paddingLeft: "max(0.5rem, var(--safe-left))", paddingRight: "max(0.5rem, var(--safe-right))" }}
						className="fixed inset-x-0 z-20 flex flex-col gap-1 border-t border-neutral-500/20 bg-white py-2 outline-none md:hidden dark:bg-neutral-900"
					>
						{rest.map((i) => (
							<a key={i.href} href={i.href} aria-current={current(i)} className={link} onClick={() => send("choose")}>
								<i.icon className="size-4" />
								{i.label}
							</a>
						))}
					</div>
				</>
			)}
			<nav aria-label="Phone" style={{ height: "calc(3.5rem + var(--safe-bottom))", paddingBottom: "var(--safe-bottom)", paddingLeft: "var(--safe-left)", paddingRight: "var(--safe-right)" }} className="fixed inset-x-0 bottom-0 z-30 flex items-stretch justify-around border-t border-neutral-500/20 bg-white md:hidden dark:bg-neutral-900">
				{bar.map((i) => (
					<a key={i.href} href={i.href} aria-current={current(i)} className={barLink}>
						<i.icon className="size-5" />
						{i.label}
					</a>
				))}
				{showBell && !desktop ? bell("bar") : null}
				<button ref={moreButton} type="button" aria-label="More" aria-expanded={more} onClick={() => send("toggle")} className={barLink}>
					<Menu className="size-5" />
					More
				</button>
			</nav>
		</div>
	);
}

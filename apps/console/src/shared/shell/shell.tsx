"use client";
import { ArrowLeft, Menu, MessagesSquare } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { NavEntry, SystemManifest } from "../manifest";
import { PaneHost } from "../panes/pane-host";
import { PaneProvider } from "../panes/pane-context";
import { ChatBarHost } from "../chat-bar/chat-bar";
import { nextMoreOpen, type MoreEvent } from "./more-sheet";
import { ReplyNotifier } from "./reply-notifier";
import { Sidebar } from "./sidebar";
import { WhatsNew } from "./whats-new";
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
function ShellFrame({ systems, banner, pair, bell }: { systems: readonly SystemManifest[]; /** The connection banner: pinned at the top of the content area. */ banner?: ReactNode; /** The pair page body. */ pair?: ReactNode; /** The needs-you bell, for the sidebar (`side`) or the phone bar (`bar`). Not shown on the pair page. */ bell?: (variant: "bar" | "side") => ReactNode }): ReactNode {
	const resolved = useRoute(systems);
	const desktop = useDesktop();
	const showBell = bell && resolved.kind !== "pair";
	const path = resolved.kind === "route" ? resolved.route.path : "";
	useEffect(() => {
		applyOldLocation();
	}, []);
	const [more, setMore] = useState(false);
	const send = useCallback((e: MoreEvent) => setMore((o) => nextMoreOpen(o, e)), []);
	const [sessions, setSessions] = useState(false); // the phone's full-screen sessions list, opened from More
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
			{desktop && resolved.kind !== "pair" ? <Sidebar systems={systems} bell={showBell ? bell("side") : undefined} /> : null}
			<main className="relative flex min-w-0 flex-1 flex-col md:pb-0!" style={{ paddingBottom: "calc(4rem + var(--safe-bottom))" }}>
				{banner}
				<PaneHost systems={systems} pair={pair} />
			</main>
			{/* The floating chat bar: once, above both panes, on every page and layout (it docks into the focused thread pane's slot). */}
			<ChatBarHost />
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
						{desktop ? null : (
							<button type="button" data-testid="more-sessions" className={link} onClick={() => { send("choose"); setSessions(true); }}>
								<MessagesSquare className="size-4" />
								Sessions
							</button>
						)}
						{rest.map((i) => (
							<a key={i.href} href={i.href} aria-current={current(i)} className={link} onClick={() => send("choose")}>
								<i.icon className="size-4" />
								{i.label}
							</a>
						))}
					</div>
				</>
			)}
			{/* Phone, on a thread: the old console's floating "Back to list" (the thread page has no header toggle of its own). */}
			{!desktop && !sessions && path === "/threads" ? (
				<button type="button" aria-label="Back to list" data-testid="mobile-back" onClick={() => setSessions(true)} className="fixed left-2 z-20 flex size-11 items-center justify-center rounded-full border bg-card/90 text-muted-foreground shadow-lg backdrop-blur" style={{ top: "calc(var(--safe-top) + 0.5rem)" }}>
					<ArrowLeft className="size-5" aria-hidden="true" />
				</button>
			) : null}
			{sessions && !desktop && resolved.kind !== "pair" ? <Sidebar systems={systems} variant="phone" onClose={() => setSessions(false)} /> : null}
			{resolved.kind !== "pair" ? (
				<>
					<ReplyNotifier />
					<WhatsNew />
				</>
			) : null}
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

/** The shell, inside the pane provider. Same props as ShellFrame. */
export function Shell(props: Parameters<typeof ShellFrame>[0]): ReactNode {
	return (
		<PaneProvider systems={props.systems}>
			<ShellFrame {...props} />
		</PaneProvider>
	);
}

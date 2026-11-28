"use client";

/**
 * THE FLOATING CHAT BAR: one pill, mounted once in the root layout, talking to the ONE thread the
 * AttachedThreadProvider holds, whatever page is open. It has NO stream and mounts no session model: it posts to the
 * thread's submit route (steering when a turn runs), aborts through the abort route, and shows "working…" from the
 * events channel (see attached-thread.tsx). Drafts share the thread page's key.
 *
 * Docking is automatic (there is no pop-out/dock button). On the attached thread's own page the bar renders nothing: the page
 * composer IS the chat (Cmd/Ctrl+J focuses it), except in viz mode where the bar shows there and replaces it. On any OTHER thread
 * page the bar floats over it with a "Swap to <thread>" pill; the page's composer steps aside (thread-chat.tsx pads its strips by
 * --chat-bar-over), so there is only ever one composer, and the pill attaches that page's thread, which docks into it.
 * Only the chip, the switcher and the shortcuts are eager; the input half (chat-bar-composer.tsx) loads on first expand.
 */
import { type CSSProperties, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useDockSlot } from "@/components/chat-bar/dock-slot";
import { useBarDrop } from "@/components/chat-bar/bar-drop";
import { ContextTree } from "@/components/chat-bar/context-tree";
import { DenStrip, useNeedsYouItems } from "@/components/chat-bar/den-strip";
import { getPageNoteAppend } from "@/components/composer/page-note-append";
import dynamic from "next/dynamic";
import { usePathname, useRouter } from "next/navigation";
import { ArrowLeftRightIcon, MessageCircleQuestionIcon, ChevronDownIcon, ChevronUpIcon, MicIcon } from "lucide-react";
import { Hint } from "@/components/ui/hint";
import { FocusThreadButton } from "@/components/chat-bar/focus-button";
import { SubagentBadges } from "@/components/chat-bar/subagent-badges";
import { cn } from "@/lib/utils";
import { BrailleSpinner } from "@/components/shell/braille-spinner";
import { useAttachedThread } from "@/components/chat-bar/attached-thread";
import { FEATURE_GRADUATED } from "@/components/thread/thread-closed";
import { abortThread as abortBarThread, onOwnThreadPage, pageThreadOf, swapTarget } from "@/components/chat-bar/chat-bar-io";
import { CompactMeter, finishDictation, publishBarDictation, useDictation, type Dictation } from "@/components/composer/dictation";
import { appendToDraft, draftKey, readDraft } from "@/lib/composer-draft";
import { setSpaceContext } from "@/components/composer/space-dictation";
import { setVizMode, useVizActive } from "@/components/viewer/viz-mode";
import { FrameBadges } from "@/components/viewer/frame-badges";
import { BarIcon } from "@/components/chat-bar/bar-icon";
import { BarSettings } from "@/components/chat-bar/bar-settings";
import { useKeyboardInset } from "@/components/chat-bar/use-keyboard-inset";
import { useBarHiddenReasons } from "@/components/chat-bar/bar-visibility";
import { BarEyeButton } from "@/components/viewer/frame-badges";
import { BarOverflow } from "@/components/chat-bar/bar-overflow";
import { useColumnRect } from "@/components/chat-bar/column-store";
import { useThreadColor } from "@/components/thread/use-thread-color";
import { useBarCards, type BarCards } from "@/components/chat-bar/chat-bar-cards";
import type { Answering } from "@/components/ask/ask-sheet";
import { askQueue, useAskQueue, useAskSession, type NoteState } from "@/components/ask/ask-session";
import { replyLabel } from "@/components/ask/ask-reply";
import { useOptionalServerEvent } from "@/components/shell/server-events";
import { effectiveWolfColor, hasWolfColor, wolfColorStyle, wolfAccentForeground, attachable, barGeometry, barHiddenFor, PHONE_QUERY, pickHomeThread, hasPagePendingAsk, subscribePagePending, BAR_EXTRAS, kbdEventForAction, resolveThreadId, threadHref, type AttachedRef, type BarThread } from "@/src/core";
import { ZC } from "@/lib/z-layers";

export { abortThread, onOwnThreadPage, submitToThread, whenBusyFor } from "@/components/chat-bar/chat-bar-io";

const loadComposer = () => import("@/components/chat-bar/chat-bar-composer");
const BarComposer = dynamic(loadComposer, { ssr: false });

/** The bar's stand-in for its composer once the attached thread has closed but a turn still runs: the same notice and Stop the thread page shows. The bar docks when the turn settles. */
function BarClosedNotice({ target, reason }: { target: AttachedRef; reason: string }) {
	return (
		<div data-testid="chat-bar-closed" className="px-3 py-2 text-sm">
			<div className="font-medium">{FEATURE_GRADUATED}</div>
			<div className="text-muted-foreground">{reason}</div>
			<button type="button" data-testid="chat-bar-closed-stop" onClick={() => void abortBarThread(target)} className="mt-2 rounded-md border px-3 py-1 text-sm">
				Stop the running turn
			</button>
		</div>
	);
}
/**
 * Finish the floating chat's own dictation run first (the words land in its draft), then run `then` (dock or navigate).
 * A page composer's run is not touched. A second call while one is pending is a no-op.
 */
let afterPending = false;
const afterBarDictation = (then?: () => void) => {
	if (afterPending) return;
	afterPending = true;
	void finishDictation("bar").then(() => then?.()).finally(() => void (afterPending = false));
};

const AskSheet = dynamic(() => import("@/components/ask/ask-sheet").then((m) => m.AskSheet), { ssr: false });
const BarCardSurface = dynamic(() => import("@/components/chat-bar/bar-card-surface").then((m) => m.BarCardSurface), { ssr: false });

/** Full-height screens (the graph canvas, the new-chat page, a thread page) run under the bar; every other page scrolls, so the open bar reserves room under its content. */
const FULL_HEIGHT = /^\/(graph|chat)(\/|$)|^\/wolf\/[^/]+\/thread(\/|$)/;

/** Wide (desktop): the floating pill. A phone (narrow, or a short touch screen in landscape: PHONE_QUERY) gets the full-width dock at the bottom. */
const canMatch = () => typeof window !== "undefined" && typeof window.matchMedia === "function";
function subscribeWide(cb: () => void): () => void {
	if (!canMatch()) return () => {};
	const mq = window.matchMedia(PHONE_QUERY);
	mq.addEventListener?.("change", cb);
	return () => mq.removeEventListener?.("change", cb);
}
/** Read synchronously (useSyncExternalStore), so a phone never paints the pill for a frame; the server snapshot is wide (desktop first). */
export function useWide(): boolean {
	return useSyncExternalStore(subscribeWide, () => (canMatch() ? !window.matchMedia(PHONE_QUERY).matches : true), () => true);
}

export function ChatBar() {
	const api = useAttachedThread();
	const pathname = usePathname();
	const wide = useWide();
	const attached = api?.attached ?? null;
	const onOwnPage = onOwnThreadPage(pathname, attached);
	// Visualization mode on the attached thread's own page: the page composer is hidden, so the bar shows there (chat and questionnaires only).
	const viz = useVizActive();
	const vizHere = onOwnPage && !!viz && !!attached && viz.wolf === attached.wolf && viz.threadId === attached.threadId;
	const onOwn = onOwnPage && !vizHere;
	const [switcher, setSwitcher] = useState<string | null>(null); // the wolf whose den sheet is open
	const chipRef = useRef<HTMLButtonElement | null>(null);
	const wrapRef = useRef<HTMLDivElement | null>(null);
	// Another thread's page: the bar floats over it with a "Swap to <thread>" pill (the page's own composer steps aside).
	// On the attached thread's own page the page composer is the docked chat and this bar renders nothing (except in viz mode).
	// swapTarget is the one predicate thread-chat.tsx also reads to step its composer aside, so a hidden composer always has its pill.
	const page = swapTarget(pathname, attached);
	const pageThreadId = page ? (resolveThreadId(page.wolf, page.slug, api?.threads[page.wolf] ?? []) ?? `${page.wolf}/${page.slug}`) : null;
	const swap = page && pageThreadId ? { wolf: page.wolf, slug: page.slug, threadId: pageThreadId } : null;
	// The pill is the way to type to that page's thread, so a minimized bar still opens over a thread page.
	const minimized = (api?.minimized ?? false) && !swap;
	const hiddenReasons = useBarHiddenReasons();
	const hidden = barHiddenFor(pathname, { reasons: hiddenReasons });
	const scrolls = !!pathname && !FULL_HEIGHT.test(pathname);

	// Shortcuts: the dispatcher hands over the KeyboardEvent; the browser's own key (Cmd+J = downloads) is swallowed only
	// when the bar (or, on its own thread's page, the page composer) actually answers.
	// Visualization mode on the attached thread (anywhere): the bar has no switcher then, so its shortcut does nothing either.
	const vizAttached = !!viz && !!attached && viz.wolf === attached.wolf && viz.threadId === attached.threadId;
	const live = useRef({ attached, onOwn, wide, minimized, setMinimized: api?.setMinimized, dictating: false, vizAttached });

	// Dictation lives HERE, not in the composer: ChatBar stays mounted across page changes (and while the composer is
	// unmounted: minimized, or the phone on a thread page), so a run keeps listening while the owner browses. The
	// transcript goes to the composer when it is mounted, else straight into the thread's draft. Enabled only while a
	// thread is popped out; ⌘D routing is in dictation.tsx (shortcutHook).
	const composerAppend = useRef<((t: string) => void) | null>(null);
	const registerAppend = useCallback((fn: ((t: string) => void) | null) => void (composerAppend.current = fn), []);
	const dictation = useDictation({
		kind: "bar",
		enabled: !!attached,
		// The bar unmounting mid-run (the app shell going away) saves what was heard into the popped-out thread's draft.
		onOrphan: (t) => {
			const a = live.current.attached;
			if (a) appendToDraft(draftKey(a.wolf, a.threadId), t);
		},
		append: (t) => {
			if (composerAppend.current) return composerAppend.current(t);
			const note = getPageNoteAppend(); // the thread page's own open questionnaire note (the bar has no composer there)
			if (note && live.current.onOwn) return note(t);
			const a = live.current.attached;
			if (!a) return;
			appendToDraft(draftKey(a.wolf, a.threadId), t);
		},
	});

	// On its own thread's page the bar never shows, even while dictating: the page composer stays put and highlights
	// itself (thread-chat.tsx). Leaving the page mid-run makes `onOwn` false, and the bar appears with the run live.
	const dictating = dictation.active;
	const own = onOwn;
	const dockSlot = useDockSlot();
	live.current = { attached, onOwn, wide, minimized, setMinimized: api?.setMinimized, dictating, vizAttached };
	const full = !!attached && !own && !hidden && !minimized;
	const shown = !!attached && !own && !hidden;
	const docked = own && !!dockSlot && !hidden;

	// Published so the popped-out thread's own page shows and drives the same run (use-thread-dictation.ts). Every field
	// the page reads is a dep (phase/active/error for the state, toggle/stop/finish/cancel for the actions, levelRef for
	// the meter); clearError only sets state, so a stale copy is as good as the current one.
	useEffect(() => {
		publishBarDictation(dictation, shown || docked);
	// eslint-disable-next-line react-hooks/exhaustive-deps -- the listed dictation fields are the ones the page reads; the dictation object itself is new every render
	}, [dictation.phase, dictation.error, dictation.active, dictation.levelRef, dictation.toggle, dictation.stop, dictation.finish, dictation.cancel, shown, docked]);
	useEffect(() => () => publishBarDictation(null), []);
	// The Bar lives in one host element for good. Docked, the host moves into the thread page's dock slot (the page's composer position); otherwise it sits
	// in this component's own mount point. Moving a DOM node keeps the React tree as is: composer sending state, attachments and the switcher survive.
	const mountRef = useRef<HTMLDivElement | null>(null);
	const [host, setHost] = useState<HTMLElement | null>(null);
	useLayoutEffect(() => {
		const el = document.createElement("div");
		el.className = "contents";
		mountRef.current?.appendChild(el);
		setHost(el);
		return () => el.remove();
	}, []);
	const placed = useRef(false);
	useLayoutEffect(() => {
		if (!host) return;
		const to = docked && dockSlot ? dockSlot : mountRef.current;
		if (!to || host.parentNode === to) return;
		// FLIP: slide from where the bar was to where it lands (only on a real dock/undock, never on the first placement or under reduced motion).
		const el = wrapRef.current;
		const from = placed.current && el ? el.getBoundingClientRect() : null;
		placed.current = true;
		to.appendChild(host);
		if (!el || !from || typeof el.animate !== "function" || (typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches)) return;
		const now = el.getBoundingClientRect();
		const dx = from.left - now.left;
		const dy = from.top - now.top;
		if (Math.abs(dx) > 1 || Math.abs(dy) > 1) el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0, 0)" }], { duration: 200, easing: "ease-out" });
	}, [host, docked, dockSlot]);
	// Space dictation needs the attached thread (the autosend is addressed to it) and its composer's draft (typed text means Space is typing).
	useEffect(() => {
		setSpaceContext(() => {
			const a = live.current.attached;
			if (!a) return null;
			const field = document.querySelector<HTMLTextAreaElement>("[data-chat-composer] textarea");
			return { thread: { wolf: a.wolf, threadId: a.threadId }, draft: field ? field.value : readDraft(draftKey(a.wolf, a.threadId)) };
		});
		return () => setSpaceContext(null);
	}, []);

	// Docking is automatic and never clears the attachment: on the attached thread's own page the page composer IS the chat
	// (this bar renders nothing there), on any other thread page the bar floats with a swap pill, elsewhere it floats as is.

	useEffect(() => {
		const focusInput = (n = 0) => {
			const el = document.querySelector('[data-testid="chat-bar"] textarea') as HTMLTextAreaElement | null;
			if (el) el.focus();
			else if (n < 30) requestAnimationFrame(() => focusInput(n + 1));
		};
		const onFocus = (e: Event) => {
			const kev = (e as CustomEvent<{ event?: KeyboardEvent }>).detail?.event;
			const l = live.current;
			// Nothing attached: the icon is the chat; focus it (Enter opens it).
			if (!l.attached) {
				const icon = document.querySelector('[data-testid="chat-bar-expand"]') as HTMLElement | null;
				if (!icon) return;
				kev?.preventDefault();
				icon.focus();
				return;
			}
			// On its own page the docked bar is the input; the page's own composer only when the bar is not docked there (no slot).
			if (l.onOwn) {
				const page = (document.querySelector('[data-testid="chat-bar"] textarea') ?? document.querySelector('[data-testid="composer"] textarea')) as HTMLTextAreaElement | null;
				if (!page) return;
				kev?.preventDefault();
				page.focus();
				return;
			}
			if (!l.attached || !l.wide) return;
			kev?.preventDefault();
			if (l.minimized) l.setMinimized?.(false);
			focusInput();
		};
		const onSwitcher = (e: Event) => {
			const kev = (e as CustomEvent<{ event?: KeyboardEvent }>).detail?.event;
			const l = live.current;
			if (!BAR_EXTRAS.switcher || !l.attached || !l.wide || l.onOwn || l.vizAttached) return;
			kev?.preventDefault();
			if (l.minimized) l.setMinimized?.(false);
			setSwitcher(l.attached.wolf);
		};
		window.addEventListener(kbdEventForAction("focus-chat-bar"), onFocus);
		window.addEventListener(kbdEventForAction("chat-bar-switcher"), onSwitcher);
		return () => {
			window.removeEventListener(kbdEventForAction("focus-chat-bar"), onFocus);
			window.removeEventListener(kbdEventForAction("chat-bar-switcher"), onSwitcher);
		};
	}, []);

	// Scroll room: while the full bar floats over a scrolling page, main reserves its height (--chat-bar-reserve, globals.css).
	useLayoutEffect(() => {
		const root = document.documentElement;
		if (!full || (wide && !scrolls) || !wrapRef.current) {
			root.style.removeProperty("--chat-bar-reserve");
			return;
		}
		const el = wrapRef.current;
		// The dock sits flush at the bottom (no gap); the pill floats 12px up. The full-screen sheet covers the page, so its height is not reserved.
		const set = () => {
			if (el.dataset.state === "sheet") return;
			root.style.setProperty("--chat-bar-reserve", `${Math.ceil(el.getBoundingClientRect().height) + (wide ? 32 : 0)}px`);
		};
		set();
		const ro = new ResizeObserver(set);
		ro.observe(el);
		return () => {
			ro.disconnect();
			root.style.removeProperty("--chat-bar-reserve");
		};
	}, [full, scrolls, wide, attached?.wolf, attached?.threadId]);

	// --chat-bar-top: how far the top of the bar (swap pill included, plus the bar's own bottom offset) sits above the viewport bottom,
	// so other pages (the graph controls) can sit above it. 0px with no bar; written once per frame; removed on cleanup.
	const hasSwap = !!swap;
	useLayoutEffect(() => {
		const root = document.documentElement;
		if (!shown || !wrapRef.current) {
			root.style.removeProperty("--chat-bar-top");
			return;
		}
		const el = wrapRef.current;
		const set = () => {
			if (el.dataset.state === "sheet") return void root.style.removeProperty("--chat-bar-top");
			const pill = el.querySelector<HTMLElement>('[data-testid="chat-bar-swap-wrap"]');
			const top = Math.min(el.getBoundingClientRect().top, pill ? pill.getBoundingClientRect().top : Infinity);
			root.style.setProperty("--chat-bar-top", `${Math.max(0, Math.ceil(window.innerHeight - top))}px`);
		};
		set();
		let frame = 0;
		const schedule = () => {
			if (frame) return;
			frame = requestAnimationFrame(() => {
				frame = 0;
				set();
			});
		};
		const ro = new ResizeObserver(schedule);
		ro.observe(el);
		const vv = window.visualViewport;
		vv?.addEventListener("resize", schedule);
		vv?.addEventListener("scroll", schedule);
		window.addEventListener("resize", schedule);
		return () => {
			if (frame) cancelAnimationFrame(frame);
			ro.disconnect();
			vv?.removeEventListener("resize", schedule);
			vv?.removeEventListener("scroll", schedule);
			window.removeEventListener("resize", schedule);
			root.style.removeProperty("--chat-bar-top");
		};
	}, [shown, minimized, wide, hasSwap, attached?.wolf, attached?.threadId]);

	// Over another thread's page: that page's dock (sub-agent strip, pinned strip) pads its bottom by the bar's real height
	// (--chat-bar-over, read in thread-chat.tsx) so nothing of it peeks out under or behind the bar.
	const overPage = !!swap && shown;
	useLayoutEffect(() => {
		const root = document.documentElement;
		if (!overPage || !wrapRef.current) {
			root.style.removeProperty("--chat-bar-over");
			return;
		}
		const el = wrapRef.current;
		// How far the bar (and the swap pill above it) reaches up from the bottom edge: measured, not guessed, so the pad is right for the
		// floating pill (12px gap), the phone dock (flush, lifted by the keyboard inset) and a pill that wraps. The full-screen sheet covers the page: no pad.
		const set = () => {
			if (el.dataset.state === "sheet") return void root.style.removeProperty("--chat-bar-over");
			const pill = el.querySelector<HTMLElement>('[data-testid="chat-bar-swap-wrap"]');
			const top = Math.min(el.getBoundingClientRect().top, pill ? pill.getBoundingClientRect().top : Infinity);
			// Clamped: with the iOS keyboard up the dock rides high, and the page's strips must not be squeezed to nothing.
			const pad = Math.min(Math.max(0, Math.ceil(window.innerHeight - top)), Math.floor(0.6 * window.innerHeight));
			root.style.setProperty("--chat-bar-over", `${pad}px`);
		};
		set();
		// visualViewport fires resize/scroll in bursts while the keyboard animates: one measure per frame.
		let frame = 0;
		const schedule = () => {
			if (frame) return;
			frame = requestAnimationFrame(() => {
				frame = 0;
				set();
			});
		};
		const ro = new ResizeObserver(schedule);
		ro.observe(el);
		// The phone keyboard lifts the dock (bottom: inset) without resizing it: re-measure when the visual viewport moves.
		const vv = window.visualViewport;
		vv?.addEventListener("resize", schedule);
		vv?.addEventListener("scroll", schedule);
		window.addEventListener("resize", schedule);
		return () => {
			if (frame) cancelAnimationFrame(frame);
			ro.disconnect();
			vv?.removeEventListener("resize", schedule);
			vv?.removeEventListener("scroll", schedule);
			window.removeEventListener("resize", schedule);
			root.style.removeProperty("--chat-bar-over");
		};
	}, [overPage, minimized, wide, attached?.wolf, attached?.threadId]);

	// Viz mode: the viewer's scroller pads its bottom by the bar's real height (--chat-bar-h) so the last lines clear the floating bar.
	useLayoutEffect(() => {
		const root = document.documentElement;
		if (!vizHere || !wrapRef.current) {
			root.style.removeProperty("--chat-bar-h");
			return;
		}
		const el = wrapRef.current;
		const set = () => {
			if (el.dataset.state === "sheet") return;
			root.style.setProperty("--chat-bar-h", `${Math.ceil(el.getBoundingClientRect().height)}px`);
		};
		set();
		const ro = new ResizeObserver(set);
		ro.observe(el);
		return () => {
			ro.disconnect();
			root.style.removeProperty("--chat-bar-h");
		};
	}, [vizHere, minimized, wide, attached?.wolf, attached?.threadId]);

	// Focus returns to the chip; after a pick the re-keyed Bar has a NEW chip, so the focus waits for it.
	const refocus = useRef(false);
	const closeSwitcher = useCallback(() => {
		setSwitcher(null);
		refocus.current = true;
		chipRef.current?.focus();
	}, []);
	useEffect(() => {
		if (!refocus.current) return;
		refocus.current = false;
		chipRef.current?.focus();
	}, [attached?.wolf, attached?.threadId]);

	// A hidden bar closes its switcher (it must not reappear on return); and the input chunk preloads when idle,
	// so a cold Cmd+J finds the textarea.
	useEffect(() => {
		if (!shown) setSwitcher(null);
	}, [shown]);
	useEffect(() => {
		if (!attached) return;
		const idle = (window as { requestIdleCallback?: (cb: () => void) => number }).requestIdleCallback;
		if (idle) idle(() => void loadComposer());
		else setTimeout(() => void loadComposer(), 200);
	// eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on whether a thread is attached, not on the attached object identity
	}, [!!attached]);

	const content = (() => {
		if (!api || hidden) return null;
		// Nothing attached (a fresh browser, the hub down): the icon is still on every page; a press attaches the owner's home thread.
		if (!attached) return <DetachedIcon phone={!wide} dictation={dictation} />;
		// The attached thread's own page: the page composer is the chat there.
		if (own && !dockSlot) return null;
		if (!host) return null;
		// ALWAYS the same portal into the same host element: docking moves the host in the DOM (effect above), never the React tree, so the Bar is not remounted.
		return createPortal(<Bar key={`${attached.wolf}/${attached.threadId}`} docked={docked} swap={swap} phone={!wide} target={attached} wrapRef={wrapRef} chipRef={chipRef} switcher={switcher} setSwitcher={setSwitcher} closeSwitcher={closeSwitcher} dictation={dictation} registerAppend={registerAppend} />, host);
	})();
	return <div ref={mountRef} className="contents">{content}</div>;
}

/** The icon with nothing attached: it opens the owner's home thread (the bar attaches it) when there is one. */
/** The bar's own message composer, not a field of the questionnaire or its in-place answer composer (focusing those must not fold it). */
function isBarComposerField(t: EventTarget): boolean {
	const el = t as HTMLElement;
	return el.tagName === "TEXTAREA" && !!el.closest('[data-testid="composer"]') && !el.closest('[data-testid="ask-inline-composer"]');
}

function DetachedIcon({ phone, dictation }: { phone: boolean; dictation: Dictation }) {
	const api = useAttachedThread()!;
	const needsYou = api.groups.reduce((n, g) => n + g.needsYou, 0);
	return (
		<BarIcon
			phone={phone}
			label={needsYou > 0 ? `Open chat (${needsYou} waiting for you)` : "Open chat"}
			color="var(--border)"
			wolfStatus="online"
			needsYou={needsYou}
			working={false}
			dictation={dictation}
			onExpand={() => {
				const home = pickHomeThread(api.wolves, api.threads);
				if (home) api.attach(home);
				api.setMinimized(false);
			}}
		/>
	);
}

export function attachedThreadTitle(api: NonNullable<ReturnType<typeof useAttachedThread>>, a: AttachedRef): string {
	const t = api.attachedThread;
	return t ? (t.kind === "home" ? a.wolf : t.title) : a.slug;
}

/** A downward swipe of at least this many px on the sheet's handle closes it. */
const SWIPE_CLOSE_PX = 60;

function Bar({ docked = false, target, swap, phone, wrapRef, chipRef, switcher, setSwitcher, closeSwitcher, dictation, registerAppend }: {
	/** In the thread page's dock slot: static, full width of the slot, not floating. */
	docked?: boolean;
	dictation: Dictation;
	registerAppend: (fn: ((t: string) => void) | null) => void;
	target: AttachedRef;
	/** The thread page the bar floats over, when it is not the attached thread: the bar offers a swap to it. */
	swap: { wolf: string; slug: string; threadId: string } | null;
	phone: boolean;
	wrapRef: React.RefObject<HTMLDivElement | null>;
	chipRef: React.RefObject<HTMLButtonElement | null>;
	switcher: string | null;
	setSwitcher: (v: string | null | ((s: string | null) => string | null)) => void;
	closeSwitcher: () => void;
}) {
	const api = useAttachedThread()!;
	const { setMinimized, working, attachedThread, groups } = api;
	// Images dropped on the bar (floating or docked) attach through the composer (bar-drop.ts); `dropping` lights the bar up.
	const { dropping, props: dropProps } = useBarDrop(docked);
	const minimized = api.minimized && !swap;
	const needsYouTotal = groups.reduce((n, g) => n + g.needsYou, 0);
	const all = useMemo(() => Object.values(api.threads).flatMap((l) => l ?? []), [api.threads]);
	const wolfColor = api.wolves.find((w) => w.name === target.wolf)?.color;
	const color = useThreadColor({ id: target.threadId, ...(attachedThread?.kind ? { kind: attachedThread.kind } : {}), ...(attachedThread?.parentThreadId ? { parentThreadId: attachedThread.parentThreadId } : {}) }, all, wolfColor).hex;
	const wolfKey = effectiveWolfColor({ name: target.wolf, color: wolfColor }, api.threads[target.wolf]?.find((t) => t.kind === "home")?.id);
	const wolfTint = hasWolfColor(wolfKey);
	const router = useRouter();
	const pathname = usePathname();
	const onThreadPage = onOwnThreadPage(pathname, target);
	// The fade backdrop is for a thread page's scrolling transcript only; derived from the route on render, so it switches with the page and never flashes.
	const overTranscript = pageThreadOf(pathname) !== null;
	const rawCards = useBarCards(target, working, BAR_EXTRAS.cards || BAR_EXTRAS.peek || BAR_EXTRAS.ask);
	// A paged `ask` questionnaire has its own sheet (never the classic card path: the whole-card route refuses it). The other cards and the peek follow their extras.
	const queue = useAskQueue(BAR_EXTRAS.ask ? askQueue(rawCards.pending) : []);
	const askCard = queue.current;
	const cards: BarCards = {
		...rawCards,
		pending: BAR_EXTRAS.cards ? rawCards.pending.filter((p) => !p.card.paged) : [],
		peek: BAR_EXTRAS.peek ? rawCards.peek : null,
		superseded: BAR_EXTRAS.cards ? rawCards.superseded : [],
		error: BAR_EXTRAS.cards ? rawCards.error : null,
	};
	const [answering, setAnswering] = useState<Answering | null>(null);
	const answeringNow = (() => {
		if (!answering || !askCard || askCard.callId !== answering.callId) return null;
		const i = askCard.card.fields.findIndex((f) => f.id === answering.qid);
		return i < 0 || !(askCard.card.steps?.[askCard.pageIndex ?? 0]?.fields ?? []).includes(answering.qid) ? null : replyLabel(askCard.card.fields[i]!);
	})();
	useEffect(() => {
		// The targeted question left the page (or the card is gone): the chip goes.
		if (answering && !answeringNow) setAnswering(null);
	}, [answering, answeringNow]);
	// While a question is answered in its sheet the bottom composer is hidden and the sheet fills the space it used.
	const composing = answering !== null && answeringNow !== null;
	// One questionnaire session for the bar: the answers, the page cursor and the note (the bar composer is the note's while the sheet is expanded).
	// Collapsing moves the note into the bar's normal draft: the text through the draft store, the images through the composer's sink.
	const noteSink = useRef<((n: NoteState) => void) | null>(null);
	const registerNoteSink = useCallback((fn: ((n: NoteState) => void) | null) => void (noteSink.current = fn), []);
	const session = useAskSession(target, askCard, {
		onSubmitted: (id) => rawCards.settle(id),
		queued: queue.ids,
		onRefetch: rawCards.refetch,
		onCollapse: (n) => {
			if (n.text.trim() !== "") appendToDraft(draftKey(target.wolf, target.threadId), n.text);
			noteSink.current?.(n);
		},
	});
	// Phone only: the dock can expand into a full-screen sheet (chevron). A pending questionnaire does NOT open it: it renders inline in the dock, above the composer, as in the thread.
	const [sheet, setSheet] = useState(false);
	const inset = useKeyboardInset(phone);
	// Inline, the ask scrolls inside the visible area: 55% of the viewport, less the iOS keyboard (the dock sits above it, `inset` is its height).
	const inlineCap = `min(55dvh, 55vh, calc((100dvh - ${inset}px) * 0.55))`;
	// Phone: focusing the composer folds an open questionnaire to its header so the keyboard fits; blurring (or tapping the header) brings it back. Answers live in the session, so nothing is lost.
	const focusCollapsed = useRef(false);
	// A fold belongs to one questionnaire: a new card (or none) starts clean, so a stale flag never reopens the next one.
	const askCallId = askCard?.callId;
	useEffect(() => {
		focusCollapsed.current = false;
	}, [askCallId]);
	const sheetCard = askCard ? (
		session.expanded ? (
			<div data-testid="ask-sheet-host" data-composing={composing ? "true" : undefined} style={phone ? (sheet ? undefined : { maxHeight: inlineCap }) : composing ? undefined : { borderColor: color }} className={cn("flex min-h-0 flex-col overflow-hidden bg-card", phone ? (sheet ? "flex-1" : "shrink-0") : cn("rounded-t-2xl border border-b-0", composing ? "max-h-[85vh]" : "max-h-[70vh]"))}>
				<AskSheet key={askCard.callId} target={target} session={session} queue={queue} answering={answering} setAnswering={setAnswering} dictation={dictation} />
			</div>
		) : (
			<button type="button" data-testid="ask-sheet-reopen" aria-label={phone ? "Show the questions" : undefined} onClick={() => { focusCollapsed.current = false; session.setExpanded(true); }} className={cn("wp-card-enter flex min-h-11 w-full items-center justify-between gap-2 border-l-2 border-l-(color:--thread-accent) bg-card px-3 text-left font-ui text-xs transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50", phone ? "rounded-none border-y" : "rounded-xl border")}>
				{phone ? (
					<>
						<span className="min-w-0 truncate font-medium text-foreground" data-testid="ask-reopen-title">{askCard.card.steps?.[session.page]?.title ?? askCard.card.title ?? "Questions"}</span>
						<span className="flex shrink-0 items-center gap-1 text-muted-foreground"><span data-testid="ask-reopen-count">{session.page + 1} of {session.pages}</span><ChevronUpIcon aria-hidden className="size-4" /></span>
					</>
				) : (
					<>
						<span className="font-medium text-foreground">{queue.count >= 2 ? `Questions waiting (${queue.count})` : "Questions waiting"}</span>
						<ChevronUpIcon aria-hidden className="size-4 text-muted-foreground" />
					</>
				)}
			</button>
		)
	) : null;
	const raised = useRaisedAt(BAR_EXTRAS.badge && api.attached !== null);
	const approvals = useApprovalEntries(BAR_EXTRAS.badge && api.attached !== null);
	const waiting = useMemo(() => (BAR_EXTRAS.badge ? oldestFirst(waitingElsewhere(api.threads, target), raised) : []), [api.threads, target, raised]);
	const title = attachedThread ? (attachedThread.kind === "home" ? target.wolf : attachedThread.title) : target.slug;
	// The composer stays at the same spot in the tree, so the draft survives both ways.
	const swipeFrom = useRef<{ x: number; y: number } | null>(null);
	const opener = useRef<"strip" | "chevron">("chevron");
	const wasSheet = useRef(false);
	const openedForCard = useRef(false);
	const pendingCount = cards.pending.length + (askCard ? 1 : 0);
	useEffect(() => {
		// Answering the last card closes a sheet that was opened for it; a sheet opened to type stays.
		if (sheet && openedForCard.current && pendingCount === 0) {
			openedForCard.current = false;
			// Not while the owner is typing: a focused input or a draft in it keeps the sheet.
			const input = wrapRef.current?.querySelector("textarea");
			if (input && (document.activeElement === input || input.value.trim() !== "")) return;
			setSheet(false);
		}
	// eslint-disable-next-line react-hooks/exhaustive-deps -- wrapRef is a stable ref object
	}, [sheet, pendingCount]);
	const openSheet = (forCard: boolean) => {
		openedForCard.current = forCard;
		opener.current = forCard ? "strip" : "chevron";
		setSheet(true);
	};
	// The sheet is a modal: focus goes in on open and back to what opened it on close; Esc closes it from anywhere; the page behind does not scroll.
	useEffect(() => {
		if (!sheet) {
			if (wasSheet.current) {
				wasSheet.current = false;
				const back = document.querySelector<HTMLElement>(`[data-testid="${opener.current === "strip" ? "bar-strip" : "bar-sheet-open"}"]`) ?? document.querySelector<HTMLElement>('[data-testid="chat-bar-settings"]');
				back?.focus();
			}
			return;
		}
		wasSheet.current = true;
		document.querySelector<HTMLElement>('[data-testid="bar-sheet-close"]')?.focus();
		const prevOverflow = document.body.style.overflow;
		document.body.style.overflow = "hidden";
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== "Escape" || e.defaultPrevented) return;
			e.preventDefault();
			setSheet(false);
		};
		document.addEventListener("keydown", onKey);
		return () => {
			document.body.style.overflow = prevOverflow;
			document.removeEventListener("keydown", onKey);
		};
	}, [sheet]);
	const trapTab = (e: React.KeyboardEvent) => {
		if (!sheet || e.key !== "Tab") return;
		const box = wrapRef.current;
		if (!box) return;
		const items = Array.from(box.querySelectorAll<HTMLElement>('button:not([disabled]), textarea, input:not([type="hidden"]), a[href], [tabindex]:not([tabindex="-1"])')).filter((el) => !el.closest("[hidden]"));
		if (items.length === 0) return;
		const first = items[0]!;
		const last = items[items.length - 1]!;
		const at = document.activeElement;
		if (e.shiftKey && (at === first || !box.contains(at))) {
			e.preventDefault();
			last.focus();
		} else if (!e.shiftKey && (at === last || !box.contains(at))) {
			e.preventDefault();
			first.focus();
		}
	};
	const hasSurface = (BAR_EXTRAS.cards || BAR_EXTRAS.peek) && (cards.pending.length > 0 || cards.superseded.length > 0 || !!cards.peek || !!cards.error);

	// Visualization mode: chat and questionnaires only (no needs-you badge, no thread switcher), and on the phone the dock sits over the viewer's full-screen sheet (z-40).
	const vizActive = useVizActive();
	const vizOn = !!vizActive && vizActive.wolf === target.wolf && vizActive.threadId === target.threadId;
	const badge = BAR_EXTRAS.badge && !vizOn && (waiting.length > 0 || approvals.length > 0) ? <NeedsYouBadge waiting={waiting} all={all} approvals={approvals} /> : null;
	// Same source as the thread page's strip, so the two always agree on what is running.
	const subagentChip = vizOn ? null : <SubagentBadges wolf={target.wolf} slug={target.slug} threadId={target.threadId} />;
	const lead = <>{badge}{subagentChip}</>;
	// Every badge of the bar (frame chips, needs-you, approvals, running sub-agents) rides one scrolling row inside the bar's surface, between the card slot and the header.
	const chipRow = (
		<FrameBadges bar wolf={target.wolf} threadId={target.threadId} vizOn={vizOn} lead={lead} onNavigate={onThreadPage ? undefined : (view) => router.push(`${threadHref(target.wolf, target.threadId)}?view=${encodeURIComponent(view)}`)} />
	);
	const chip = (
		<button
			ref={chipRef}
			type="button"
			data-testid="chat-bar-chip"
			aria-haspopup={BAR_EXTRAS.switcher ? "dialog" : undefined}
			aria-expanded={BAR_EXTRAS.switcher ? switcher !== null : undefined}
			onClick={() => (BAR_EXTRAS.switcher ? (vizOn ? undefined : setSwitcher((s) => (s ? null : target.wolf))) : afterBarDictation(() => router.push(threadHref(target.wolf, target.threadId))))}
			className={cn("flex min-w-0 items-center gap-1.5 rounded-full px-2.5 py-1 font-ui text-xs hover:bg-accent", phone ? "min-h-11 min-w-24 max-w-[60vw] shrink" : "max-w-56")}
			title={`${target.wolf} · ${title}`}
		>
			<span data-testid="chat-bar-dot" className="size-2 shrink-0 rounded-full" style={{ backgroundColor: color }} />
			<span className="truncate">{title}</span>
			{title !== target.wolf && <span data-testid="chat-bar-chip-wolf" className="shrink-0 truncate text-muted-foreground max-w-20">{target.wolf}</span>}
			{working && <BrailleSpinner />}
			{dictation.active && <MicIcon data-testid="chat-bar-listening" className="size-3 shrink-0 text-red-500" />}
		</button>
	);

	const swapThread = swap ? api.threads[swap.wolf]?.find((t) => t.id === swap.threadId) : undefined;
	const swapTitle = swap ? (swapThread ? (swapThread.kind === "home" ? swap.wolf : swapThread.title) : swap.slug) : "";
	// The page's thread is waiting on the owner: the thread list says needs-you, OR the page itself reports a pending paged ask (page-pending.ts; the list can lag
	// after a reconnect). Its ask sheet is hidden under the bar (thread-chat.tsx), so the pill turns amber and says Answer; choosing it docks into the page.
	// Covers asks only: approvals are work-request scoped (/api/needs-you has no thread), so they cannot be tied to this thread and show in the badge row instead.
	const pageAsk = useSyncExternalStore(subscribePagePending, () => (swap ? hasPagePendingAsk(swap.wolf, swap.threadId) : false), () => false);
	const swapNeedsYou = swapThread?.status === "needs-you" || pageAsk;
	const swapLabel = swapNeedsYou ? `Answer ${swapTitle}` : `Swap to ${swapTitle}`;
	// Desktop: centred on the page column (the thread chat column, else main). A narrow column is compact: the secondary controls move into a ... menu.
	const col = useColumnRect();
	const geo = barGeometry({ colLeft: col.left, colWidth: col.width, viewportWidth: (typeof window === "undefined" ? 0 : window.innerWidth) || 1280 });
	const compact = !phone && geo.compact;
	// Not while a send's POST is in flight: a failed send puts the text back into this bar's composer, which a swap would have unmounted.
	// Narrow gap left: if the attachment changes elsewhere (another tab/wolf) mid-send, the keyed Bar remounts and `sending` resets.
	const [sending, setSending] = useState(false);
	// The swap control is the attached wolf's den button (den-strip.tsx): over another thread's page it shows the swap icon, and a tap attaches that page's thread (the bar docks into it).
	// Leaving for a thread's page (the sheet's footer) waits for a running dictation, so its words land in the draft. Visualization mode is the stored per-thread choice the page reads on arrival.
	const leave = (wolf: string, threadId: string, viz: boolean) =>
		afterBarDictation(() => {
			setSwitcher(null); // the tree stays open until the run has finished and the page opens
			if (viz) setVizMode(wolf, threadId, true);
			router.push(threadHref(wolf, threadId));
		});
	const treeItems = useNeedsYouItems(switcher !== null);
	const tree = (phone: boolean) => (BAR_EXTRAS.switcher && switcher && !vizOn ? <ContextTree key={switcher} wolf={switcher} items={treeItems} phone={phone} onClose={closeSwitcher} onLeave={leave} /> : null);
	const phoneTree = tree(true);
	const deskTree = tree(false);
	const denSwap = swap ? { wolf: target.wolf, label: swapLabel, needsYou: swapNeedsYou, busy: sending } : null;
	const onDenSwap = () => void (swap && !sending && afterBarDictation(() => api.attach({ wolf: swap.wolf, threadId: swap.threadId, slug: swap.slug })));

	// Collapsed: a small draggable icon on every screen size. It keeps the bar's `chat-bar` test id and "minimized" state; over another thread's page the bar never collapses (`minimized` is false then), because the swap pill is the way to type there.
	if (minimized) {
		return (
			<BarIcon
				phone={phone}
				label={needsYouTotal > 0 ? `Expand chat bar (${needsYouTotal} waiting for you)` : "Expand chat bar"}
				color={color}
				wolfStatus={api.wolves.find((w) => w.name === target.wolf)?.status ?? "online"}
				needsYou={needsYouTotal}
				working={working}
				dictation={dictation}
				onExpand={() => setMinimized(false)}
			/>
		);
	}

	if (phone) {
		const bottomPad = inset > 0 ? 0 : "env(safe-area-inset-bottom)";
		const tap = "flex min-h-11 min-w-11 items-center justify-center rounded-full text-muted-foreground hover:bg-accent";
		const asSheet = sheet && !minimized;
		return (
			<>
			{asSheet && <button type="button" tabIndex={-1} aria-label="Close chat" data-testid="bar-sheet-backdrop" onClick={() => setSheet(false)} className={`fixed inset-0 ${ZC.chatBackdrop} bg-black/40`} />}
			<div
				ref={wrapRef}
				data-testid="chat-bar"
				data-layout="dock"
				data-wolf-color={wolfTint ? wolfKey : undefined}
				data-dropping={dropping ? "true" : undefined}
				{...dropProps}
				data-state={minimized ? "minimized" : sheet ? "sheet" : "open"}
				{...(sheet && !minimized ? { role: "dialog", "aria-modal": true, "aria-label": `Chat with ${title}` } : {})}
				// Docked in the thread page's slot (not a sheet): the dock is a static block that takes its own height in the page, so the last messages are never under it.
				className={cn("flex flex-col border-t bg-card", dropping && "ring-2 ring-inset ring-(color:--thread-accent)", docked && !sheet ? "relative w-full" : "fixed inset-x-0", sheet ? cn(ZC.chatSheet, askCard ? "" : "rounded-t-2xl") : docked ? "" : ZC.chatBar)}
				// A bottom sheet: sized to its content and capped at 70dvh (long content scrolls inside), anchored above the keyboard (bottom: inset), the page dimmed behind it.
				style={{ ...(docked && !sheet ? {} : { bottom: inset }), paddingBottom: bottomPad, paddingLeft: "env(safe-area-inset-left)", paddingRight: "env(safe-area-inset-right)", ...(wolfTint ? { ...wolfColorStyle(wolfKey), "--thread-accent": "var(--wolf-accent)", "--thread-accent-foreground": wolfAccentForeground(wolfKey), backgroundImage: "linear-gradient(var(--wolf-tint), var(--wolf-tint))" } : {}), ...(composing ? {} : { borderColor: wolfTint ? "var(--wolf-accent)" : color }), ...(sheet ? (askCard ? { height: "100dvh", maxHeight: "100dvh" } : { maxHeight: "70dvh" }) : {}) }}
				onKeyDown={trapTab}
				onFocusCapture={(e) => {
					if (askCard && !composing && session.expanded && !sheet && isBarComposerField(e.target)) { focusCollapsed.current = true; session.setExpanded(false); }
				}}
				onBlurCapture={(e) => {
					if (focusCollapsed.current && isBarComposerField(e.target)) { focusCollapsed.current = false; session.setExpanded(true); }
				}}
			>
				{!sheet && phoneTree}
				{!sheet && !minimized && sheetCard && <div data-testid="bar-ask-inline" className="flex min-h-0 shrink-0 flex-col pb-1 pt-2">{sheetCard}</div>}
				{sheet && !minimized && (
					<div
						data-testid="bar-sheet-handle"
						className="relative flex min-h-11 shrink-0 touch-none items-center justify-center"
						onTouchStart={(e) => {
							const t = e.touches[0];
							swipeFrom.current = t ? { x: t.clientX, y: t.clientY } : null;
						}}
						onTouchCancel={() => void (swipeFrom.current = null)}
						onTouchEnd={(e) => {
							const from = swipeFrom.current;
							swipeFrom.current = null;
							const t = e.changedTouches[0];
							if (!from || !t) return;
							const dy = t.clientY - from.y;
							if (dy >= SWIPE_CLOSE_PX && dy > Math.abs(t.clientX - from.x)) setSheet(false); // mostly-horizontal swipes are ignored
						}}
					>
						<span aria-hidden className="h-1 w-10 rounded-full bg-muted-foreground/40" />
						<button type="button" aria-label="Close full screen" data-testid="bar-sheet-close" onClick={() => setSheet(false)} className={cn(tap, "absolute right-1")}>
							<ChevronDownIcon className="size-5" />
						</button>
					</div>
				)}
				{sheet && !minimized && (
					<div data-slot="chat-bar-card-surface" data-testid="chat-bar-card-surface" className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2">
						{sheetCard}
						{hasSurface ? <BarCardSurface key={`${target.wolf}:${target.threadId}`} target={target} cards={cards} /> : sheetCard ? null : BAR_EXTRAS.cards || BAR_EXTRAS.peek ? <p className="px-2 py-3 font-ui text-sm text-muted-foreground">Nothing waiting. Write a message below.</p> : null}
					</div>
				)}
				{!sheet && !minimized && hasSurface && (
					<button
						type="button"
						data-testid="bar-strip"
						onClick={() => openSheet(cards.pending.length > 0)}
						className="flex min-h-11 w-full items-center justify-between gap-2 border-b px-3 text-left font-ui text-sm hover:bg-accent"
					>
						<span className="truncate">{cards.pending.length > 0 ? (cards.pending.length === 1 ? "1 card waiting" : `${cards.pending.length} cards waiting`) : cards.error ? "Could not send. Tap to see" : cards.superseded.length > 0 ? "Replied instead. Tap to see" : "New reply. Tap to read"}</span>
						<ChevronUpIcon className="size-4 shrink-0 text-muted-foreground" />
					</button>
				)}
				{!minimized && !sheet && chipRow}
				<div className="relative flex items-center gap-1 px-1.5">
					{chip}
					<FocusThreadButton target={{ wolf: target.wolf, threadId: target.threadId }} className="min-h-11 min-w-11" />
					{!sheet && !minimized && !vizOn && <DenStrip inline swap={denSwap} onSwap={onDenSwap} open={BAR_EXTRAS.switcher ? switcher : null} setOpen={setSwitcher} />}
					{sheet && badge}
					{working && <span data-testid="chat-bar-working" className="font-ui text-xs text-muted-foreground">working…</span>}
					<div className="ml-auto flex items-center">
						<BarSettings wolf={target.wolf} slug={target.slug} phone buttonClass={tap} extra={sheet ? undefined : (close) => (
							<button type="button" aria-label="Open full screen" data-testid="bar-sheet-open" onClick={() => { close(); openSheet(false); }} className="flex min-h-11 w-full items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-muted/60">
								<ChevronUpIcon aria-hidden className="size-4" />
								<span>Full screen</span>
							</button>
						)} />
						<Hint label="Minimize">
							<button type="button" aria-label="Minimize chat bar" data-testid="chat-bar-minimize" onClick={() => setMinimized(true)} className={tap}>
								<ChevronDownIcon className="size-4" />
							</button>
						</Hint>
					</div>
				</div>
				{sheet && phoneTree}
				{!minimized && (api.closedReason !== undefined ? <BarClosedNotice target={target} reason={api.closedReason} /> : composing ? null : <BarComposer phone docked={docked} target={target} onSending={setSending} title={vizOn ? target.wolf : title} cardOpen={pendingCount > 0} askOpen={!!askCard} onReplied={cards.replied} dictation={dictation} registerAppend={registerAppend} session={askCard ? session : undefined} registerNoteSink={registerNoteSink} />)}
			</div>
			</>
		);
	}

	// The header's secondary controls: inline on a wide column, inside the ⋯ menu on a narrow one (where the swap pill joins them).
	const deskControls = (
		<>
			<BarEyeButton wolf={target.wolf} threadId={target.threadId} />
			<BarSettings wolf={target.wolf} slug={target.slug} phone={false} buttonClass="rounded-md p-1 text-muted-foreground hover:bg-accent" />
			{!swap && (
				<Hint label="Minimize">
					<button type="button" aria-label="Minimize chat bar" data-testid="chat-bar-minimize" onClick={() => setMinimized(true)} className="rounded-md p-1 text-muted-foreground hover:bg-accent">
						<ChevronDownIcon className="size-4" />
					</button>
				</Hint>
			)}
			{compact && swap && (
				<Hint label={swapLabel}>
					<button
						type="button"
						data-testid="chat-bar-swap"
						data-needs-you={swapNeedsYou ? "true" : undefined}
						aria-label={swapLabel}
						disabled={sending}
						onClick={() => void (!sending && afterBarDictation(() => api.attach({ wolf: swap.wolf, threadId: swap.threadId, slug: swap.slug })))}
						className={cn("rounded-md p-1 text-muted-foreground hover:bg-accent", swapNeedsYou && "text-amber-600 dark:text-amber-400")}
					>
						{swapNeedsYou ? <MessageCircleQuestionIcon aria-hidden className="size-4" /> : <ArrowLeftRightIcon aria-hidden className="size-4" />}
					</button>
				</Hint>
			)}
		</>
	);

	return (
		<div ref={wrapRef} data-testid="chat-bar" data-state="open" data-dropping={dropping ? "true" : undefined} {...dropProps} data-compact={compact ? "true" : undefined} data-docked={docked ? "true" : undefined} data-wolf-color={wolfTint ? wolfKey : undefined} className={docked ? "relative w-full" : `fixed bottom-3 ${ZC.chatBar} -translate-x-1/2`} style={{ ...(docked ? {} : { left: geo.left, width: geo.width }), ...(wolfTint ? { ...wolfColorStyle(wolfKey), "--thread-accent": "var(--wolf-accent)", "--thread-accent-foreground": wolfAccentForeground(wolfKey) } : {}) } as CSSProperties}>
			{/* Floating over a thread page only: an opaque page-colour backdrop under the den strip, the bar and the gap below it, with a soft fade at its top edge, so thread text never shows through. */}
			{!docked && overTranscript && <div aria-hidden data-testid="chat-bar-backdrop" className="pointer-events-none absolute -bottom-3 -top-6 -inset-x-3 -z-10 bg-gradient-to-t from-background from-[calc(100%-1.5rem)] to-transparent" />}
			{!vizOn && <DenStrip swap={denSwap} onSwap={onDenSwap} open={BAR_EXTRAS.switcher ? switcher : null} setOpen={setSwitcher} />}
			{/* Card surface slot (PtJkpk6): the thread's pending question cards and the last-reply peek mount here, above the input. */}
			<div data-slot="chat-bar-card-surface" data-testid="chat-bar-card-surface" className={cn("empty:hidden", askCard && session.expanded ? "" : "mb-2")}>
				{sheetCard}
				{hasSurface && <BarCardSurface key={`${target.wolf}:${target.threadId}`} target={target} cards={cards} />}
			</div>
			<div className={cn("relative rounded-2xl border bg-card", dropping && "ring-2 ring-(color:--thread-accent)", askCard && session.expanded ? "rounded-t-none border-t-0" : "focus-within:ring-1 focus-within:ring-(color:--thread-accent)")} style={{ ...(wolfTint ? { backgroundImage: "linear-gradient(var(--wolf-tint), var(--wolf-tint))" } : {}), ...(composing ? {} : { borderColor: wolfTint ? "var(--wolf-accent)" : color }) }}>
				{deskTree}
				{chipRow}
				<div className="flex items-center gap-1 px-1.5 pt-1">
					{chip}
					<FocusThreadButton target={{ wolf: target.wolf, threadId: target.threadId }} />
					{working && <span data-testid="chat-bar-working" className="font-ui text-xs text-muted-foreground">working…</span>}
					<div className="ml-auto flex items-center gap-0.5">{compact ? <BarOverflow>{deskControls}</BarOverflow> : deskControls}</div>
				</div>
				{api.closedReason !== undefined ? <BarClosedNotice target={target} reason={api.closedReason} /> : composing ? null : <BarComposer docked={docked} target={target} onSending={setSending} title={title} cardOpen={pendingCount > 0} askOpen={!!askCard} onReplied={cards.replied} dictation={dictation} registerAppend={registerAppend} session={askCard ? session : undefined} registerNoteSink={registerNoteSink} />}
			</div>
		</div>
	);
}

/** Threads on any wolf waiting for the owner, other than the attached one (home / feature threads only, no subagents). List order; `oldestFirst` re-sorts it by when each thread's oldest card was raised. */
export function waitingElsewhere(threads: Record<string, readonly BarThread[] | undefined>, current: Pick<AttachedRef, "wolf" | "threadId">): (BarThread & { wolf: string })[] {
	return Object.entries(threads).flatMap(([wolf, list]) =>
		(list ?? []).filter((t) => t.status === "needs-you" && !(wolf === current.wolf && t.id === current.threadId) && attachable(t)).map((t) => ({ ...t, wolf })),
	);
}

/** `wolf\nthreadId` → raisedAt (ms) of that thread's oldest pending card, from GET /api/needs-you. Empty when the route fails (list order then). */
export type RaisedAt = ReadonlyMap<string, number>;

/** Waiting threads sorted by their oldest card's raisedAt, oldest first; threads with no known time keep list order after the known ones. Stable. */
export function oldestFirst<T extends { id: string; wolf: string }>(list: readonly T[], raised: RaisedAt): T[] {
	const at = (t: T) => raised.get(`${t.wolf}\n${t.id}`) ?? Infinity;
	return list.map((t, i) => ({ t, i })).sort((a, b) => (at(a.t) === at(b.t) ? a.i - b.i : at(a.t) < at(b.t) ? -1 : 1)).map((x) => x.t);
}

/** Fetches /api/needs-you once and again on every needs-you-changed (no polling). */
function useRaisedAt(enabled: boolean): RaisedAt {
	const [raised, setRaised] = useState<RaisedAt>(() => new Map());
	const seq = useRef(0);
	const load = useCallback(() => {
		if (!enabled) return;
		const n = ++seq.current;
		void (async () => {
			try {
				const res = await fetch("/api/needs-you", { cache: "no-store" });
				if (!res.ok || n !== seq.current) return;
				const body = (await res.json()) as { items?: { wolf: string; threadId: string; raisedAt: string }[] };
				if (n !== seq.current || !Array.isArray(body.items)) return;
				const m = new Map<string, number>();
				for (const it of body.items) {
					const t = Date.parse(it.raisedAt);
					const k = `${it.wolf}\n${it.threadId}`;
					if (!Number.isNaN(t) && t < (m.get(k) ?? Infinity)) m.set(k, t);
				}
				setRaised(m);
			} catch {
				/* list order */
			}
		})();
	}, [enabled]);
	useEffect(() => load(), [load]);
	useOptionalServerEvent("needs-you-changed", load);
	return raised;
}

/** A pending owner approval as GET /api/needs-you lists it. */
export interface ApprovalEntry { requestId: string; workId: string; label: string; href: string }

/** The pending owner approvals: fetched once, refetched on needs-you-changed and work-request-changed (no polling). */
function useApprovalEntries(enabled: boolean): ApprovalEntry[] {
	const [list, setList] = useState<ApprovalEntry[]>([]);
	const seq = useRef(0);
	const load = useCallback(() => {
		if (!enabled) return;
		const n = ++seq.current;
		void (async () => {
			try {
				const res = await fetch("/api/needs-you", { cache: "no-store" });
				if (!res.ok || n !== seq.current) return;
				const body = (await res.json()) as { approvals?: ApprovalEntry[] };
				if (n === seq.current && Array.isArray(body.approvals)) setList(body.approvals);
			} catch {
				/* keep the last list */
			}
		})();
	}, [enabled]);
	useEffect(() => load(), [load]);
	useOptionalServerEvent("needs-you-changed", load);
	useOptionalServerEvent("work-request-changed", load);
	return list;
}

/** Another thread has a card waiting: count + that thread's color dot. One tap attaches the bar to the oldest waiting one (no toast, no auto-switch). */
export function NeedsYouBadge({ waiting, all, approvals }: { waiting: (BarThread & { wolf: string })[]; all: BarThread[]; approvals: ApprovalEntry[] }) {
	const api = useAttachedThread()!;
	const router = useRouter();
	const first = waiting[0];
	const color = useThreadColor(first ? { id: first.id, ...(first.kind ? { kind: first.kind } : {}), ...(first.parentThreadId ? { parentThreadId: first.parentThreadId } : {}) } : { id: "" }, all, first ? api.wolves.find((w) => w.name === first.wolf)?.color : undefined).hex;
	const total = waiting.length + approvals.length;
	return (
		<span className="flex shrink-0 items-center gap-1">
			<button
				type="button"
				data-testid="chat-bar-needs-you"
				data-thread={first?.id}
				title={first ? `${total} waiting for you · oldest: ${first.title}` : `${total} waiting for you · ${approvals[0]!.label}`}
				aria-label={first ? `${total} waiting for you. Attach the bar to ${first.title}` : `${total} waiting for you. Open ${approvals[0]!.label}`}
				onClick={() => (first ? api.attach({ wolf: first.wolf, threadId: first.id }) : router.push(approvals[0]!.href))}
				className="flex shrink-0 items-center gap-1 rounded-full border border-amber-500/40 bg-card px-2.5 py-1 font-ui text-xs text-amber-400 hover:bg-accent max-md:min-h-11"
			>
				<span className="size-1.5 rounded-full" style={{ backgroundColor: color }} />
				{total}
			</button>
			{approvals.slice(0, 2).map((a) => (
				<button key={a.requestId} type="button" data-testid="chat-bar-approval" title={a.label} onClick={() => router.push(a.href)} className="max-w-[12rem] shrink-0 truncate rounded-full border border-amber-500/40 bg-card px-2.5 py-1 font-ui text-xs text-amber-400 hover:bg-accent max-md:min-h-11">
					{a.label}
				</button>
			))}
		</span>
	);
}

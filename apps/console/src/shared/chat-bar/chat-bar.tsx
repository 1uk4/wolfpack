"use client";

/**
 * THE FLOATING CHAT BAR: one pill, mounted once in the shell (a sibling of the panes, so it survives navigation and layout changes), talking to the ONE
 * thread the AttachedThreadProvider holds: the focused pane's thread, else the other pane's, else the last one held. It shares the thread's live session
 * (useSharedThreadSession), so a pane showing the same thread and the bar read one session and one stream.
 *
 * Docking is automatic. On the attached thread's own pane the bar moves into that pane's dock slot (ThreadPage leaves it) and is the pane's composer; with no
 * slot yet it renders nothing. When the focused pane shows ANOTHER thread the bar floats over the pane area with a "Swap to <thread>" pill. Elsewhere it floats as is.
 * Cards open in a pane (useOpenThread); the bar never changes the layout otherwise. Only the chip, the switcher and the shortcuts are eager; the input half
 * (chat-bar-composer.tsx) loads on first expand.
 *
 * F17e: not carried over because the piece they hang on is not in this console yet: the paged `ask` sheet (the ask files), the page half of the
 * visualization mode (the bar's half is here; the page that publishes setVizActive waits for the frame pane), the frame pane (frame chips show, but opening
 * one has no pane yet), the needs-you / approvals badge (its extra is off).
 */
import { motionEnabled } from "../ui/motion";
import { createPortal } from "react-dom";
import {
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import { ArrowLeftRightIcon, ChevronDownIcon, UploadIcon, ChevronUpIcon, MessageCircleQuestionIcon, MessageSquareIcon, MicIcon } from "lucide-react";
import { actionForBinding, eventBinding, kbdEventForAction } from "../ui/keyboard";
import { isCovered } from "../viewer/cover";
import { barGeometry } from "./bar-geometry";
import { BAR_EXTRAS } from "../thread/chat-bar";
import { wolfColorOf, hasWolfColor, wolfAccentForeground, wolfColorStyle } from "../thread/wolf-color";
import { hasPagePendingAsk, subscribePagePending } from "../thread/page-pending";
import { PHONE_QUERY } from "../thread/phone-viewport";
import { pickHomeThread } from "../thread/home-thread";
import type { AttachedRef } from "../thread/chat-bar";
import { mergeEdit } from "../../systems/thread/model/composer-rules";
import { createDrafts } from "../../systems/thread/model/drafts";
import { FEATURE_GRADUATED } from "../../systems/thread/model/thread-closed";
import { barAccent } from "../../systems/thread/model/thread-color";
import { useSharedThreadSession } from "../../systems/thread/model/session";
import { useLayoutOptional } from "../panes/pane-context";
import { useFrameComposerDeps, useFrameThreadApi } from "../shell/frame-data";
import { useSystems } from "../shell/systems-context";
import { cn } from "../ui/cn";
import { QueuedStack } from "./queued-stack";
import { useAskDemo } from "./ask-demo";
import { dismissQueuedDemo, queuedDemoRows } from "./queued-demo";
import { Hint } from "../ui/hint";
import { RuntimeContext } from "../app/app";
import { AttachedThreadProvider, useAttachedThread } from "./attached-thread";
import { BarCardSurface } from "./bar-card-surface";
import { useOwnerRows } from "./rows/owner-rows";
import { BarAsk } from "./bar-ask";
import { publishBarAskHost, setAskNote, setAskOpened, supersedeAsks, useAskAction, useAskDock, useAskNote, useOpenAskCard } from "./ask-note";
import { setSpaceContext } from "./space-dictation";
import { useBarDrop } from "./bar-drop";
import { publishBarShown, useBarDictation, type BarDictation } from "./bar-dictation";
import { BarIcon, PHONE_TAB_BAR } from "./bar-icon";
import { useOpenThread } from "./bar-open";
import { BarOverflow } from "./bar-overflow";
import { BarHead } from "./bar-head";
import { BAR_ICON, BAR_ICON_BUTTON } from "./bar-icon-button";
import { BarSettings, useThreadSteer } from "./bar-settings";
import { ModelBadge } from "./model-badge";
import { barCardClass, barReserve, floatingBottom, fullHeightRoute, reservedPanes } from "./bar-reserve";
import { routeTranscript } from "./bar-transcript";
import { getPageNoteAppend } from "./page-note-append";
import { setVizMode, useVizActive } from "./viz-mode";
import { useBarHidden, useFocusedPaneId } from "./bar-visibility";
import { BAR_Z } from "./bar-z";
import { onOwnThreadPage, swapTarget } from "./chat-bar-io";
import { isSupersedable, useBarCards, type BarCards } from "./chat-bar-cards";
import { ContextTree } from "./switcher/context-tree";
import { useNeedsYouItems } from "./needs-you-items";
import { useDockSlot } from "./dock-slot";
import { FocusThreadButton } from "./focus-button";
import { usePaneAreaRect } from "./pane-area";
import { SubagentBadges } from "./subagent-badges";
import { zClass } from "../ui/z-layers";
import { useKeyboardInset } from "./use-keyboard-inset";
import { isFinishedRun, loopName } from "../thread/loop-run";
import { BackToThread, FinishedRunMeta, RunReplyHint } from "./finished-run";
import { useLoopRun } from "./loop-run";

const loadComposer = () => import("./chat-bar-composer");
const BarComposer = lazy(loadComposer);

/** The bar's stand-in for its composer once the attached thread has closed but a turn still runs: the same notice and Stop the thread page shows. The bar docks when the turn settles. */
const CLOSED_BY_OWNER = "Closed by you";
function BarClosedNotice({ reason, running, onStop, onReopen }: { reason: string; running: boolean; onStop: () => void; onReopen: () => void }) {
  const btn = "mt-2 mr-2 inline-flex min-h-11 items-center rounded-md border px-3 text-sm hover:bg-accent";
  return (
    <div data-testid="chat-bar-closed" className="px-3 py-2 text-sm">
      <div className="font-medium">{reason}</div>
      {running && (
        <button type="button" data-testid="chat-bar-closed-stop" onClick={onStop} className={btn}>
          Stop the running turn
        </button>
      )}
      {reason === CLOSED_BY_OWNER && (
        <button type="button" data-testid="chat-bar-closed-reopen" onClick={onReopen} className={btn}>
          Reopen
        </button>
      )}
    </div>
  );
}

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
  return useSyncExternalStore(
    subscribeWide,
    () => (canMatch() ? !window.matchMedia(PHONE_QUERY).matches : true),
    () => true,
  );
}

/**
 * The shortcuts the bar answers: the registry (core/ui/keyboard.ts) names them, this hands the bar the KeyboardEvent as a window event, the way the
 * old dispatcher did. Mounted once with the bar; the bar's own listeners swallow the browser's key (Cmd+J = downloads) only when they answer.
 * Esc is not a registry binding: like the old dispatcher's fallback, a bare Esc nothing else claimed (no field, no surfaced layer: defaultPrevented)
 * cancels the bar's live dictation run by sending `wolfpack:kbd-cancel-dictation`, which the bar listens for (the same event name as before).
 */
function useBarShortcuts(dictating: () => boolean): void {
  const active = useRef(dictating);
  active.current = dictating;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === "Escape" && active.current()) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("wolfpack:kbd-cancel-dictation"));
        return;
      }
      const action = actionForBinding(eventBinding(e));
      if ((action !== "focus-chat-bar" && action !== "chat-bar-switcher") || isCovered()) return;
      window.dispatchEvent(new CustomEvent(kbdEventForAction(action), { detail: { event: e } }));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

export function ChatBar() {
  const api = useAttachedThread();
  const layoutValue = useLayoutOptional();
  const { systems } = useSystems();
  const wide = useWide();
  const attached = api?.attached ?? null;
  const layout = layoutValue?.layout ?? null;
  const onOwnPage = !!layout && onOwnThreadPage(layout, systems, attached);
  // Visualization mode on the attached thread's own pane: the page composer is hidden, so the bar shows there (chat and questionnaires only).
  const viz = useVizActive();
  const vizAttached = !!viz && !!attached && viz.wolf === attached.wolf && viz.threadId === attached.threadId;
  const vizHere = onOwnPage && vizAttached;
  const onOwn = onOwnPage && !vizHere;
  const [switcher, setSwitcher] = useState<string | null>(null); // the wolf whose den sheet is open
  const chipRef = useRef<HTMLButtonElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  // Another thread's pane has focus: the bar floats over it with a "Swap to <thread>" pill. swapTarget is the one predicate for it.
  const swap = layout ? swapTarget(layout, systems, attached) : null;
  // The pill is the way to type to that pane's thread, so a minimized bar still opens over it.
  const minimized = (api?.minimized ?? false) && !swap;
  const hidden = useBarHidden();
  const [barTick, setBarTick] = useState(0);
  const bumpBarTick = useCallback(() => setBarTick((n) => n + 1), []);
  const live = useRef({ attached, onOwn, wide, minimized, setMinimized: api?.setMinimized, vizAttached });
  const dictatingRef = useRef(false);
  useBarShortcuts(() => dictatingRef.current);

  // Dictation lives HERE, not in the composer: the bar stays mounted across navigation (and while the composer is unmounted: minimized, or on the
  // phone), so a run keeps listening while the owner browses. The transcript goes to the composer when it is mounted, else straight into the draft.
  const deps = useFrameComposerDeps();
  const drafts = useMemo(() => createDrafts(deps.draftPort), [deps.draftPort]);
  const composerAppend = useRef<((t: string) => void) | null>(null);
  const registerAppend = useCallback((fn: ((t: string) => void) | null) => void (composerAppend.current = fn), []);
  const dictation = useBarDictation(deps.dictationEnv, (t) => {
    // Also what an unmounting bar's last words become: no composer, so the attached thread's draft keeps them.
    void routeTranscript(t, {
      composer: composerAppend.current,
      pageNote: getPageNoteAppend(),
      onOwn: live.current.onOwn,
      attached: live.current.attached,
      drafts,
    });
  });

  dictatingRef.current = dictation.active;
  const dictation_cancel = dictation.cancel;
  const cancelRef = useRef(dictation_cancel);
  cancelRef.current = dictation_cancel;
  useEffect(() => {
    const cancel = () => cancelRef.current();
    window.addEventListener("wolfpack:kbd-cancel-dictation", cancel);
    return () => window.removeEventListener("wolfpack:kbd-cancel-dictation", cancel);
  }, []);
  const paneId = useFocusedPaneId();
  const dockSlot = useDockSlot(paneId);
  live.current = { attached, onOwn, wide, minimized, setMinimized: api?.setMinimized, vizAttached };
  const full = !!attached && !onOwn && !hidden && !minimized;
  const shown = !!attached && !onOwn && !hidden;
  const docked = onOwn && !!dockSlot && !hidden;

  // Leaving the attached thread's own page collapses the bar to its icon (same thread; a tap expands it, and that stays until the next navigation).
  // Coming back restores the docked bar, but only if it was this collapse that minimized it.
  const prevOnPage = useRef(onOwnPage);
  const autoCollapsed = useRef(false);
  const setMin = api?.setMinimized;
  useEffect(() => {
    const was = prevOnPage.current;
    prevOnPage.current = onOwnPage;
    if (!attached || !setMin) return;
    if (was && !onOwnPage && !swap) {
      if (!live.current.minimized) {
        autoCollapsed.current = true;
        setMin(true);
      }
    } else if (!was && onOwnPage && autoCollapsed.current) {
      autoCollapsed.current = false;
      setMin(false);
    }
  }, [onOwnPage]); // oxlint-disable-line react-hooks/exhaustive-deps -- reacts to the page change only

  // Space dictation needs the attached thread (the autosend is addressed to it) and its composer's draft (typed text means Space is typing). The bar is always
  // mounted, so a Space-hold with the bar collapsed (no composer) still autosends. With no composer on screen the draft is the saved one, read when the attachment or the bar's state changes.
  const savedDraft = useRef("");
  useEffect(() => {
    savedDraft.current = "";
    if (!attached) return;
    let gone = false;
    void drafts.load(attached.threadId).then((d) => void (!gone && (savedDraft.current = d)));
    return () => void (gone = true);
  }, [drafts, attached?.threadId, minimized, onOwn, docked]); // oxlint-disable-line react-hooks/exhaustive-deps -- keyed on the thread id, not the ref object
  // The composer registers the same context while it is mounted and clears it when it unmounts; this runs after every render, so the bar's takes over again the moment the composer is gone.
  useEffect(() => {
    setSpaceContext(() => {
      const a = live.current.attached;
      if (!a) return null;
      const field = document.querySelector<HTMLTextAreaElement>("[data-chat-composer] textarea");
      return { thread: { wolf: a.wolf, threadId: a.threadId }, draft: field ? field.value : savedDraft.current };
    });
  });
  useEffect(() => () => setSpaceContext(null), []);

  // A page composer hides its own meter while the bar is on screen (it carries the meter).
  useEffect(() => {
    publishBarShown(shown || docked);
  }, [shown, docked]);
  useEffect(() => () => publishBarShown(false), []);

  // The Bar lives in one host element for good. Docked, the host moves into the focused pane's dock slot (the page's composer position); otherwise it sits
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
    if (!el || !from || typeof el.animate !== "function" || !motionEnabled()) return;
    const now = el.getBoundingClientRect();
    const dx = from.left - now.left;
    const dy = from.top - now.top;
    if (Math.abs(dx) > 1 || Math.abs(dy) > 1)
      el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0, 0)" }], { duration: 200, easing: "ease-out" });
  }, [host, docked, dockSlot]);

  useEffect(() => {
    const focusInput = (n = 0) => {
      const el = document.querySelector('[data-testid="chat-bar"] textarea') as HTMLTextAreaElement | null;
      if (el) el.focus({ preventScroll: true });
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
      // On its own page the docked bar is the input; the pane's own composer only when the bar is not docked there (no slot).
      if (l.onOwn) {
        const field = (document.querySelector('[data-testid="chat-bar"] textarea') ??
          document.querySelector('[data-testid="composer"] textarea')) as HTMLTextAreaElement | null;
        if (!field) return;
        kev?.preventDefault();
        field.focus({ preventScroll: true });
        return;
      }
      if (!l.wide) return;
      kev?.preventDefault();
      if (l.minimized) l.setMinimized?.(false);
      focusInput();
    };
    const onSwitcher = (e: Event) => {
      const kev = (e as CustomEvent<{ event?: KeyboardEvent }>).detail?.event;
      const l = live.current;
      // Visualization mode on the attached thread (anywhere): the bar has no switcher then, so its shortcut does nothing either.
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

  // --chat-bar-top: how far the top of the bar (swap pill included, plus the bar's own bottom offset) sits above the viewport bottom,
  // so other surfaces (the graph controls) can sit above it. Removed when the bar is not on screen.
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
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    ro?.observe(el);
    const vv = window.visualViewport;
    vv?.addEventListener("resize", schedule);
    vv?.addEventListener("scroll", schedule);
    window.addEventListener("resize", schedule);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      ro?.disconnect();
      vv?.removeEventListener("resize", schedule);
      vv?.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      root.style.removeProperty("--chat-bar-top");
    };
  }, [shown, minimized, wide, hasSwap, attached?.wolf, attached?.threadId, barTick]);

  // Scroll room: while the full bar floats, --chat-bar-reserve is its height (the old bar's variable). The scrolling element is each pane's body, so the bar marks
  // (data-bar-reserve) the scrolling panes it floats over and pane-host pads those by the variable; a pane it does not cover, or a full-height one (graph, a thread page), is left alone.
  const area = usePaneAreaRect();
  const keyboardInset = useKeyboardInset(!wide); // the bar rides up with the keyboard: re-measure the reserve
  useLayoutEffect(() => {
    const root = document.documentElement;
    const sections = () => Array.from(document.querySelectorAll<HTMLElement>("[data-pane]"));
    const clear = () => {
      root.style.removeProperty("--chat-bar-reserve");
      for (const s of sections()) s.removeAttribute("data-bar-reserve");
    };
    if (!full || !layout || !wrapRef.current) return clear();
    const el = wrapRef.current;
    // The dock sits flush at the bottom (no gap); the pill floats 12px up. The full-screen sheet covers the page, so its height is not reserved.
    const set = () => {
      if (el.dataset.state === "sheet") return;
      const r = el.getBoundingClientRect();
      root.style.setProperty("--chat-bar-reserve", barReserve(r.height, r.top, wide, window.innerHeight));
      const secs = sections();
      const panes = secs.map((s) => {
        const index = Number(s.dataset.pane);
        const b = s.getBoundingClientRect();
        const p = layout.panes[index];
        return { index, left: b.left, width: b.width, scrolls: !!p && !fullHeightRoute(p.route, systems) };
      });
      const hit = new Set(reservedPanes({ left: r.left, width: r.width }, panes, wide));
      for (const s of secs) {
        if (hit.has(Number(s.dataset.pane))) s.setAttribute("data-bar-reserve", "true");
        else s.removeAttribute("data-bar-reserve");
      }
    };
    set();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(set);
    ro?.observe(el);
    window.addEventListener("resize", set);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", set);
      clear();
    };
  }, [full, wide, layout, systems, area.left, area.width, attached?.wolf, attached?.threadId, barTick, keyboardInset]);

  // Over another thread's pane: its dock (sub-agent strip, status panel) pads its bottom by the bar's real height (--chat-bar-over, read by the page) so nothing of it
  // peeks out under or behind the bar.
  const overPage = !!swap && shown;
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (!overPage || !wrapRef.current) {
      root.style.removeProperty("--chat-bar-over");
      return;
    }
    const el = wrapRef.current;
    // Measured, not guessed: the floating pill (12px gap), the phone dock (flush, lifted by the keyboard inset) and a swap pill that wraps all reach up differently. The sheet covers the page: no pad.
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
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    ro?.observe(el);
    const vv = window.visualViewport;
    vv?.addEventListener("resize", schedule);
    vv?.addEventListener("scroll", schedule);
    window.addEventListener("resize", schedule);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      ro?.disconnect();
      vv?.removeEventListener("resize", schedule);
      vv?.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      root.style.removeProperty("--chat-bar-over");
    };
  }, [overPage, minimized, wide, attached?.wolf, attached?.threadId, barTick]);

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
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(set);
    ro?.observe(el);
    return () => {
      ro?.disconnect();
      root.style.removeProperty("--chat-bar-h");
    };
  }, [vizHere, minimized, wide, attached?.wolf, attached?.threadId, barTick]);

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

  // A hidden bar closes its switcher (it must not reappear on return); and the input chunk preloads when idle, so a cold Cmd+J finds the textarea.
  useEffect(() => {
    if (!shown) setSwitcher(null);
  }, [shown]);
  useEffect(() => {
    if (!attached) return;
    const idle = (window as { requestIdleCallback?: (cb: () => void) => number }).requestIdleCallback;
    if (idle) idle(() => void loadComposer());
    else setTimeout(() => void loadComposer(), 200);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- keyed on whether a thread is attached, not on the attached object identity
  }, [!!attached]);

  const content = (() => {
    if (!api || hidden) return null;
    // Nothing attached (a fresh browser, the hub down): the icon is still on every page; a press attaches the owner's home thread.
    if (!attached && api.loadState === "error") return <BarLoadState error onRetry={api.refresh} />;
    if (!attached && api.loadState === "loading") return <BarLoadState />;
    if (!attached) return <DetachedIcon phone={!wide} dictation={dictation} />;
    // The attached thread's own pane without a dock slot yet: the pane's composer is the chat there.
    if (onOwn && !dockSlot) return null;
    if (!host) return null;
    // ALWAYS the same portal into the same host element: docking moves the host in the DOM (effect above), never the React tree, so the Bar is not remounted.
    return createPortal(
      <BarSession
        key={`${attached.wolf}/${attached.threadId}`}
        docked={docked}
        swap={swap}
        phone={!wide}
        target={attached}
        wrapRef={wrapRef}
        chipRef={chipRef}
        switcher={switcher}
        setSwitcher={setSwitcher}
        closeSwitcher={closeSwitcher}
        dictation={dictation}
        registerAppend={registerAppend}
        drafts={drafts}
        onMounted={bumpBarTick}
      />,
      host,
    );
  })();
  return (
    <div ref={mountRef} className="contents">
      {content}
    </div>
  );
}

/** The bar's stand-in while the hub or the thread loads (a skeleton of its two rows, composer disabled; drafts stay in the draft store and return with the real composer), or a plain error with Retry. Never absent. */
function BarLoadState({ error, onRetry }: { error?: boolean; onRetry?: () => void }) {
  const w = (typeof window === "undefined" ? 0 : window.innerWidth) || 1280;
  const geo = barGeometry({ colLeft: 0, colWidth: w, viewportWidth: w });
  return (
    <div
      data-testid="chat-bar"
      data-state="open"
      data-loading={error ? undefined : "true"}
      className={cn("fixed -translate-x-1/2", BAR_Z.chatBar)}
      style={{ left: geo.left, width: geo.width, bottom: "max(0.75rem, var(--safe-bottom))" }}
    >
      <div
        data-testid={error ? "chat-bar-error" : "chat-bar-loading"}
        role={error ? "alert" : "status"}
        className="flex flex-col gap-2 rounded-2xl border bg-card p-3 font-ui text-sm text-muted-foreground"
      >
        <div className="flex min-h-11 items-center justify-between gap-2">
          <span className="min-w-0 truncate">{error ? "Couldn't load the chat." : "Loading chat…"}</span>
          {error && (
            <button type="button" onClick={onRetry} className="min-h-11 shrink-0 rounded-lg border px-3 text-foreground hover:bg-accent">
              Retry
            </button>
          )}
        </div>
        <div className="flex min-h-11 items-center gap-2">
          <MicIcon aria-hidden className="size-4 shrink-0 opacity-50" />
          <textarea
            disabled
            rows={1}
            aria-label="Message"
            placeholder="Message"
            className="min-w-0 flex-1 resize-none rounded-lg border bg-transparent px-2 py-2 opacity-60"
          />
        </div>
      </div>
    </div>
  );
}

/** The icon with nothing attached: it opens the owner's home thread (the bar attaches it) when there is one. */
function DetachedIcon({ phone, dictation }: { phone: boolean; dictation: BarDictation }) {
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

type BarProps = {
  /** In the pane's dock slot: static, full width of the slot, not floating. */
  docked?: boolean;
  dictation: BarDictation;
  registerAppend: (fn: ((t: string) => void) | null) => void;
  drafts: ReturnType<typeof createDrafts>;
  target: AttachedRef;
  /** The thread the focused pane shows, when it is not the attached thread: the bar offers a swap to it. */
  swap: { wolf: string; slug: string; threadId: string } | null;
  phone: boolean;
  wrapRef: React.RefObject<HTMLDivElement | null>;
  chipRef: React.RefObject<HTMLButtonElement | null>;
  switcher: string | null;
  setSwitcher: (v: string | null | ((s: string | null) => string | null)) => void;
  closeSwitcher: () => void;
  /** The bar's element exists now (it loads after the thread api): the layout measurements that read wrapRef run again. */
  onMounted: () => void;
};

/** The bar over the attached thread's SHARED session: one session and one stream with any pane showing the same thread. Waits for the thread api (the hub pref is read once). */
function BarSession(props: BarProps) {
  const threadApi = useFrameThreadApi();
  if (!threadApi) return <BarLoadState />;
  return <BarWithSession {...props} threadApi={threadApi} />;
}

function BarWithSession(props: BarProps & { threadApi: NonNullable<ReturnType<typeof useFrameThreadApi>> }) {
  const { threadApi, target } = props;
  const restore = useRef<((text: string, attachments?: readonly import("@wolfpack/protocol").Attachment[]) => void) | null>(null);
  const registerRestore = useCallback((fn: typeof restore.current) => {
    restore.current = fn;
  }, []);
  const edit = useRef<typeof restore.current>(null);
  const registerEdit = useCallback((fn: typeof restore.current) => {
    edit.current = fn;
  }, []);
  const { session, snapshot } = useSharedThreadSession(threadApi, target.threadId, (text, attachments) => restore.current?.(text, attachments));
  const steerOn = useThreadSteer(target.threadId);
  useEffect(() => {
    session.setSteer(steerOn);
  }, [session, steerOn]);
  const upload = useMemo(
    () => (threadApi.uploadAttachment ? (f: File) => threadApi.uploadAttachment!(target.threadId, f) : undefined),
    [threadApi, target.threadId],
  );
  return (
    <Bar
      {...props}
      registerRestore={registerRestore}
      editRef={edit}
      registerEdit={registerEdit}
      session={session}
      snapshot={snapshot}
      upload={upload}
      steerOn={steerOn}
    />
  );
}

function Bar({
  docked = false,
  target,
  swap,
  phone,
  wrapRef,
  chipRef,
  switcher,
  setSwitcher,
  closeSwitcher,
  onMounted,
  dictation,
  registerAppend,
  drafts,
  threadApi,
  session,
  snapshot,
  upload,
  registerRestore,
  registerEdit,
  editRef,
  steerOn,
}: BarProps & {
  registerEdit: (fn: ((text: string, attachments?: readonly import("@wolfpack/protocol").Attachment[]) => void) | null) => void;
  editRef: { current: ((text: string, attachments?: readonly import("@wolfpack/protocol").Attachment[]) => void) | null };
  registerRestore: (fn: ((text: string, attachments?: readonly import("@wolfpack/protocol").Attachment[]) => void) | null) => void;
  threadApi: NonNullable<ReturnType<typeof useFrameThreadApi>>;
  session: ReturnType<typeof useSharedThreadSession>["session"];
  steerOn?: boolean;
  snapshot: ReturnType<typeof useSharedThreadSession>["snapshot"];
  upload: ((file: File) => Promise<import("@wolfpack/protocol").Attachment>) | undefined;
}) {
  const api = useAttachedThread()!;
  const [, redrawDemo] = useState(0);
  // A dev demo row is dropped locally; any other row is withdrawn on the wolf.
  const dropDemo = (id: string) => (dismissQueuedDemo(id), redrawDemo((n) => n + 1));
  const removeQueued = (id: string) => (id.startsWith("demo-") ? dropDemo(id) : void session.withdraw(id));
  // The pencil: withdraw, then the text goes back in the field (the composer when mounted, else straight into the thread's draft). Taken or gone: say so, touch nothing.
  const [editNotice, setEditNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!editNotice) return;
    const t = setTimeout(() => setEditNotice(null), 4000);
    return () => clearTimeout(t);
  }, [editNotice]);
  const putBack = (text: string, attachments?: readonly import("@wolfpack/protocol").Attachment[]) => {
    if (editRef.current) {
      editRef.current(text, attachments);
      return;
    }
    void drafts.load(target.threadId).then((d) => drafts.set(target.threadId, mergeEdit(text, d)));
  };
  const editQueued = (id: string) => {
    if (id.startsWith("demo-")) {
      const row = queuedDemoRows().find((r) => r.id === id);
      dropDemo(id);
      if (row) putBack(row.text);
      return;
    }
    void session.withdraw(id).then((r) => {
      if (r?.outcome === "withdrawn") putBack(r.text, r.attachments);
      else if (r?.outcome === "taken") setEditNotice("Already sent — couldn't edit");
    });
  };
  useLayoutEffect(() => onMounted(), []); // oxlint-disable-line react-hooks/exhaustive-deps -- once per mounted bar
  const { setMinimized, working, attachedThread, groups } = api;
  // Images dropped on the bar (floating or docked) attach through the composer (bar-drop.ts); `dropping` lights the bar up.
  const { dropping, props: dropProps } = useBarDrop(docked);
  const minimized = api.minimized && !swap;
  const needsYouTotal = groups.reduce((n, g) => n + g.needsYou, 0);
  const wolfColor = api.wolves.find((w) => w.name === target.wolf)?.color;
  const allThreads = useMemo(() => Object.values(api.threads).flatMap((l) => l ?? []), [api.threads]);
  const color = barAccent(attachedThread ?? { id: target.threadId }, allThreads, wolfColor).hex;
  // Visualization mode on this thread: the bar replaces the page's hidden composer; no switcher, den strip or sub-agent chips there, and the frame chips lead with "Show the chat".
  const vizActive = useVizActive();
  const vizOn = !!vizActive && vizActive.wolf === target.wolf && vizActive.threadId === target.threadId;
  const wolfKey = wolfColorOf({ name: target.wolf, color: wolfColor }, api.threads[target.wolf]);
  const wolfTint = hasWolfColor(wolfKey);
  const openThread = useOpenThread();
  const realCards = useBarCards(`${target.wolf}:${target.threadId}`, snapshot, working);
  const demoAsk = useAskDemo(target.threadId);
  const unsplit = demoAsk.length ? { ...realCards, pending: [...realCards.pending, ...demoAsk] } : realCards;
  const { cards: rawCards, count: messageCount, lead } = useOwnerRows(unsplit, target.threadId, session);
  const queueProps = { rows: [...snapshot.queuedRows, ...queuedDemoRows()], lead };
  const cards: BarCards = {
    ...rawCards,
    pending: BAR_EXTRAS.cards ? rawCards.pending.filter((p) => !p.card.paged) : [],
    peek: BAR_EXTRAS.peek ? rawCards.peek : null,
    superseded: BAR_EXTRAS.cards ? rawCards.superseded : [],
    error: BAR_EXTRAS.cards ? rawCards.error : null,
  };
  const [sheet, setSheet] = useState(false); // phone only: the dock can expand into a full-screen sheet (chevron)
  const inset = useKeyboardInset(phone);
  const titleOf = (t: { kind?: string; title: string }, wolf: string) => (t.kind === "home" ? wolf : t.kind === "loop" ? loopName(t.title) : t.title);
  const title = vizOn ? target.wolf : attachedThread ? titleOf(attachedThread, target.wolf) : target.slug;
  const finishedRun = isFinishedRun(attachedThread);
  const runWorkId = useLoopRun(finishedRun ? target.threadId : null).thread?.boundWorkItem;
  const swipeFrom = useRef<{ x: number; y: number } | null>(null);
  const opener = useRef<"strip" | "chevron">("chevron");
  const wasSheet = useRef(false);
  const openedForCard = useRef(false);
  const pendingCount = cards.pending.length;
  /** A paged ask waits on the attached thread: its sheet carries the note box, so the bar's own composer steps aside (TH-14.91). */
  const hasPaged = (BAR_EXTRAS.cards || BAR_EXTRAS.ask) && rawCards.pending.some((p) => p.card.paged);
  // While a sheet is open (expanded) the bar's composer is its note box (TH-14.91); put away, it is the normal composer again and the reopen strip stands in.
  const openAsk = useOpenAskCard(
    BAR_EXTRAS.cards || BAR_EXTRAS.ask
      ? rawCards.pending.filter((p) => p.card.paged).map((p) => ({ threadId: p.threadId || target.threadId, callId: p.callId }))
      : [],
  );
  // The bar draws the ask itself only on a wide screen with the bar expanded: say so, so that thread's page drops its dock sheet (and keeps it otherwise). The dock layout (a phone query match) hosts it too when the page is still 768px+ wide, where the page's own dock sheet would float above the bar.
  const pagedCount = rawCards.pending.filter((p) => p.card.paged).length;
  /** The minimized icon's count: waiting cards and questions on this thread, or the pack-wide needs-you count when that is higher. */
  const badgeCount = Math.max(needsYouTotal, rawCards.pending.length + messageCount);
  const hostsAsk = !minimized && hasPaged; // every layout draws the ask in the bar (phone dock included), so the page never draws its own
  useEffect(() => {
    publishBarAskHost(hostsAsk ? target.threadId : null);
    return () => {
      publishBarAskHost(null);
      if (!hasPaged) setAskOpened(target.threadId, false);
    };
  }, [hostsAsk, hasPaged, target.threadId]);
  const askNote = useAskNote(openAsk?.threadId ?? "", openAsk?.callId ?? "");
  const askDock = useAskDock(openAsk?.threadId ?? "", openAsk?.callId ?? "");
  const askAction = useAskAction(openAsk?.threadId ?? "", openAsk?.callId ?? "");
  const noteMode = openAsk && askNote !== undefined ? { ...(askAction ? { action: askAction } : {}) } : undefined;
  useEffect(() => {
    // Answering the last card closes a sheet that was opened for it; a sheet opened to type stays.
    if (sheet && openedForCard.current && pendingCount === 0) {
      openedForCard.current = false;
      // Not while the owner is typing: a focused input or a draft in it keeps the sheet.
      const input = wrapRef.current?.querySelector("textarea");
      if (input && (document.activeElement === input || input.value.trim() !== "")) return;
      setSheet(false);
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- wrapRef is a stable ref object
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
        const back =
          document.querySelector<HTMLElement>(`[data-testid="${opener.current === "strip" ? "bar-strip" : "bar-sheet-open"}"]`) ??
          document.querySelector<HTMLElement>('[data-testid="chat-bar-settings"]');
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
    const items = Array.from(
      box.querySelectorAll<HTMLElement>('button:not([disabled]), textarea, input:not([type="hidden"]), a[href], [tabindex]:not([tabindex="-1"])'),
    ).filter((el) => !el.closest("[hidden]"));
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

  // Every badge of the bar (frame chips, running sub-agents) rides one scrolling row inside the bar's surface, between the card slot and the header.
  const subagentChip = vizOn ? null : <SubagentBadges api={threadApi} threadId={target.threadId} busy={working} />;
  const chipRow = <ChipRow wolf={target.wolf} threadId={target.threadId} vizOn={vizOn} lead={subagentChip} />;
  const locate = <FocusThreadButton target={target} />;
  const head = (controls: React.ReactNode, isPhone: boolean) => (
    <BarHead
      wolf={target.wolf}
      title={title}
      working={working}
      listening={dictation.active}
      open={switcher !== null}
      chipRef={chipRef}
      phone={isPhone}
      onToggle={() => setSwitcher((s) => (s ? null : target.wolf))}
      onAttach={switchTo}
    >
      {working && (
        <span data-testid="chat-bar-working" data-ws-text="" className="sr-only">
          working…
        </span>
      )}
      {hasPaged && (
        <button
          type="button"
          data-testid="bar-ask-badge"
          aria-label={`Open questions (${pagedCount})`}
          onClick={() => setAskOpened(target.threadId, true)}
          className={cn(BAR_ICON_BUTTON, "relative")}
        >
          <MessageCircleQuestionIcon aria-hidden className={BAR_ICON} />
          <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-status-attention px-1 font-ui text-[10px] font-semibold leading-none text-black">
            {pagedCount}
          </span>
        </button>
      )}
      <ModelBadge wolf={target.wolf} threadId={target.threadId} phone={isPhone} />
      {controls}
    </BarHead>
  );

  const swapRun = useLoopRun(swap?.threadId).thread;
  const swapThread = swap ? (api.threads[swap.wolf]?.find((t) => t.id === swap.threadId) ?? swapRun) : undefined;
  const swapTitle = swap ? (swapThread ? titleOf(swapThread, swap.wolf) : swap.slug) : "";
  // The pane's thread is waiting on the owner: the thread list says needs-you, OR the page itself reports a pending paged ask (page-pending; the list can lag after a reconnect). The pill turns amber and says Answer; choosing it docks into the pane.
  const pageAsk = useSyncExternalStore(
    subscribePagePending,
    () => (swap ? hasPagePendingAsk(swap.wolf, swap.threadId) : false),
    () => false,
  );
  const swapNeedsYou = swapThread?.status === "needs-you" || pageAsk;
  const swapLabel = swapNeedsYou ? `Answer ${swapTitle}` : `Swap to ${swapTitle}`;
  // Desktop: centred on the pane area (both panes together). A narrow area is compact: the secondary controls move into a ... menu.
  const area = usePaneAreaRect();
  const geo = barGeometry({ colLeft: area.left, colWidth: area.width, viewportWidth: (typeof window === "undefined" ? 0 : window.innerWidth) || 1280 });
  const compact = !phone && geo.compact;
  // Not while a send's POST is in flight: a failed send puts the text back into this bar's composer, which a swap would have unmounted.
  const [sending, setSending] = useState(false);
  // Switching (swap pill, wolf pick, thread below) is off during a send and lets a running dictation finish first.
  const switchTo = sending ? undefined : (to: AttachedRef) => dictation.finish().then(() => api.attach(to));
  // Leaving for a thread's pane (the sheet's footer) waits for a running dictation, so its words land in the draft.
  const leave = (wolf: string, threadId: string, viz: boolean) => {
    setSwitcher(null); // the tree stays open until the run has finished and the pane opens
    void dictation.finish().then(() => {
      // F17e: frame pane. The mode is switched on for the thread; the page that shows it (and opens the frame) waits for the frame pane.
      if (viz) setVizMode(wolf, threadId, true);
      openThread(threadId);
    });
  };
  const treeItems = useNeedsYouItems(switcher !== null);
  const treeProps = { items: treeItems, onClose: closeSwitcher, onLeave: leave, onAttach: switchTo, wolvesOnly: vizOn };
  const tree = (isPhone: boolean) => (BAR_EXTRAS.switcher && switcher ? <ContextTree key={switcher} {...treeProps} wolf={switcher} phone={isPhone} /> : null);
  const phoneTree = tree(true);
  const runMeta = finishedRun ? <FinishedRunMeta workId={runWorkId} threadId={target.threadId} /> : null;
  const backRef = api.back;
  const backThread = backRef ? api.threads[backRef.wolf]?.find((t) => t.id === backRef.threadId) : undefined;
  const backButton = backRef ? (
    <BackToThread
      title={backThread ? titleOf(backThread, backRef.wolf) : (backRef.slug ?? backRef.threadId)}
      disabled={!switchTo}
      onBack={() => void switchTo?.(backRef)}
    />
  ) : null;
  const deskTree = tree(false);
  const doSwap = () => swap && void switchTo?.(swap);

  const composer = (extra: { phone?: boolean }) =>
    api.closedReason !== undefined ? (
      <BarClosedNotice
        reason={api.closedReason}
        running={working}
        onStop={() => void session.abort()}
        onReopen={() => void Promise.resolve(threadApi.update?.(target.threadId, { closed: false })).then(api.refresh, () => undefined)}
      />
    ) : (
      <Suspense fallback={null}>
        <BarComposer
          {...extra}
          steerOn={steerOn}
          running={snapshot.status === "streaming" || snapshot.status === "submitted"}
          docked={docked}
          target={target}
          onSending={setSending}
          title={title}
          cardOpen={pendingCount > 0}
          openCards={rawCards.pending}
          sendError={snapshot.error?.message ?? null}
          registerRestore={registerRestore}
          registerEdit={registerEdit}
          onReplied={() => {
            supersedeAsks(rawCards.pending.filter((p) => p.card.paged && isSupersedable(p)).map((p) => p.callId));
            cards.replied();
          }}
          dictation={dictation}
          registerAppend={registerAppend}
          session={session}
          upload={upload}
          drafts={drafts}
          {...(noteMode ? { noteMode } : {})}
          {...(askDock ? { answerDock: askDock } : {})}
        />
        {finishedRun && <RunReplyHint />}
      </Suspense>
    );

  // Collapsed: a small draggable icon on every screen size. Over another thread's pane the bar never collapses (`minimized` is false then), because the swap pill is the way to type there.
  if (minimized) {
    return (
      <>
        <BarIcon
          phone={phone}
          label={badgeCount > 0 ? `Expand chat bar (${badgeCount} waiting for you)` : "Expand chat bar"}
          color={color}
          wolfStatus={api.wolves.find((w) => w.name === target.wolf)?.status ?? "online"}
          needsYou={badgeCount}
          working={working}
          dictation={dictation}
          onExpand={() => {
            if (hasPaged) setAskOpened(target.threadId, true);
            setMinimized(false);
          }}
        />
      </>
    );
  }

  if (phone) {
    const bottomPad = inset > 0 ? 0 : "var(--safe-bottom)";
    const tap = "flex min-h-11 min-w-11 items-center justify-center rounded-full text-muted-foreground hover:bg-accent";
    return (
      <>
        {sheet && (
          <button
            type="button"
            tabIndex={-1}
            aria-label="Close chat"
            data-testid="bar-sheet-backdrop"
            onClick={() => setSheet(false)}
            className="fixed inset-0 z-41 bg-black/40"
          />
        )}
        {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- the bar only observes bubbled keys (Tab trap), focus and file drops for its focusable children; it is not a control itself */}
        <div
          ref={wrapRef}
          data-testid="chat-bar"
          data-layout="dock"
          data-wolf-color={wolfTint ? wolfKey : undefined}
          data-dropping={dropping ? "true" : undefined}
          {...dropProps}
          data-state={sheet ? "sheet" : "open"}
          {...(sheet ? { role: "dialog", "aria-modal": true, "aria-label": `Chat with ${title}` } : {})}
          // Docked in the pane's slot (not a sheet): the dock is a static block that takes its own height in the page, so the last messages are never under it.
          className={cn(
            "flex flex-col",
            sheet
              ? cn("border-t bg-card", BAR_Z.chatSheet, "rounded-t-2xl", dropping && "ring-2 ring-inset ring-(color:--thread-accent)")
              : docked
                ? "relative w-full px-2 pb-2"
                : cn("fixed inset-x-2", BAR_Z.chatBar),
          )}
          // A bottom sheet: sized to its content and capped at 70% of --dvh (long content scrolls inside), anchored above the keyboard (bottom: inset), the page dimmed behind it.
          style={
            {
              ...(docked && !sheet ? {} : { bottom: floatingBottom(inset, sheet) }),
              ...(sheet
                ? {
                    paddingBottom: bottomPad,
                    paddingLeft: "var(--safe-left)",
                    paddingRight: "var(--safe-right)",
                    borderColor: wolfTint ? "var(--wolf-accent)" : color,
                    maxHeight: "calc(var(--dvh) * 0.7)",
                    ...(wolfTint ? { backgroundImage: "linear-gradient(var(--wolf-tint), var(--wolf-tint))" } : {}),
                  }
                : {}),
              ...(wolfTint
                ? { ...wolfColorStyle(wolfKey), "--thread-accent": "var(--wolf-accent)", "--thread-accent-foreground": wolfAccentForeground(wolfKey) }
                : {}),
            } as CSSProperties
          }
          onKeyDown={trapTab}
        >
          {editNotice && (
            <div role="status" data-testid="queued-edit-notice" className="mx-2 mt-2 rounded-lg bg-muted px-3 py-1.5 font-ui text-xs text-muted-foreground">
              {editNotice}
            </div>
          )}
          {!sheet && backButton}
          {!phoneTree && <QueuedStack {...queueProps} onRemove={removeQueued} onEdit={editQueued} className={cn("mt-2 mb-0", docked && "mx-2")} />}
          {!sheet && phoneTree}
          <div data-testid="chat-bar-card" className={barCardClass(sheet, docked, dropping)}>
            {!sheet && hasPaged && (
              <div data-testid="bar-ask-inline" className="flex min-h-0 shrink flex-col overflow-y-auto pb-1 pt-2 empty:hidden max-h-[calc(var(--dvh)-13rem)]">
                <BarAsk wolf={target.wolf} threadId={target.threadId} />
              </div>
            )}
            {sheet && (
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
                <button
                  type="button"
                  aria-label="Close full screen"
                  data-testid="bar-sheet-close"
                  onClick={() => setSheet(false)}
                  className={cn(tap, "absolute right-1")}
                >
                  <ChevronDownIcon className="size-5" />
                </button>
              </div>
            )}
            {sheet && (
              <div
                data-slot="chat-bar-card-surface"
                data-testid="chat-bar-card-surface"
                className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2"
              >
                {hasSurface ? (
                  <BarCardSurface key={`${target.wolf}:${target.threadId}`} target={target} cards={cards} session={session} />
                ) : BAR_EXTRAS.cards || BAR_EXTRAS.peek ? (
                  <p className="px-2 py-3 font-ui text-sm text-muted-foreground">Nothing waiting. Write a message below.</p>
                ) : null}
              </div>
            )}
            {!sheet && hasSurface && (
              <button
                type="button"
                data-testid="bar-strip"
                onClick={() => openSheet(cards.pending.length > 0)}
                className="flex min-h-11 w-full items-center justify-between gap-2 border-b px-3 text-left font-ui text-sm hover:bg-accent"
              >
                <span className="truncate">
                  {cards.pending.length > 0
                    ? cards.pending.length === 1
                      ? "1 card waiting"
                      : `${cards.pending.length} cards waiting`
                    : cards.error
                      ? "Could not send. Tap to see"
                      : cards.superseded.length > 0
                        ? "Replied instead. Tap to see"
                        : "New reply. Tap to read"}
                </span>
                <ChevronUpIcon className="size-4 shrink-0 text-muted-foreground" />
              </button>
            )}
            {!sheet && chipRow}
            <div className="px-2 pt-2">
              {head(
                <>
                  {locate}
                  <BarSettings
                    threadId={target.threadId}
                    phone
                    buttonClass={BAR_ICON_BUTTON}
                    extra={
                      sheet
                        ? undefined
                        : (close) => (
                            <button
                              type="button"
                              aria-label="Open full screen"
                              data-testid="bar-sheet-open"
                              onClick={() => {
                                close();
                                openSheet(false);
                              }}
                              className="flex min-h-11 w-full items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-muted/60"
                            >
                              <ChevronUpIcon aria-hidden className="size-4" />
                              <span>Full screen</span>
                            </button>
                          )
                    }
                  />
                  <Hint label="Minimize">
                    <button
                      type="button"
                      aria-label="Minimize chat bar"
                      data-testid="chat-bar-minimize"
                      onClick={() => setMinimized(true)}
                      className={BAR_ICON_BUTTON}
                    >
                      <ChevronDownIcon className={BAR_ICON} />
                    </button>
                  </Hint>
                </>,
                true,
              )}
              {runMeta}
            </div>
            {sheet && phoneTree}
            {composer({ phone: true })}
          </div>
        </div>
      </>
    );
  }

  // The header's secondary controls: inline on a wide area, inside the ⋯ menu on a narrow one (where the swap pill joins them).
  const deskControls = (
    <>
      {locate}
      <BarSettings threadId={target.threadId} phone={false} buttonClass={BAR_ICON_BUTTON} />
      {!swap && (
        <Hint label="Minimize">
          <button type="button" aria-label="Minimize chat bar" data-testid="chat-bar-minimize" onClick={() => setMinimized(true)} className={BAR_ICON_BUTTON}>
            <ChevronDownIcon className={BAR_ICON} />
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
            onClick={doSwap}
            className={cn("rounded-md p-1 text-muted-foreground hover:bg-accent", swapNeedsYou && "text-amber-600 dark:text-amber-400")}
          >
            {swapNeedsYou ? <MessageCircleQuestionIcon aria-hidden className="size-4" /> : <ArrowLeftRightIcon aria-hidden className="size-4" />}
          </button>
        </Hint>
      )}
    </>
  );

  return (
    <div
      ref={wrapRef}
      data-testid="chat-bar"
      data-state="open"
      data-dropping={dropping ? "true" : undefined}
      {...dropProps}
      data-compact={compact ? "true" : undefined}
      data-docked={docked ? "true" : undefined}
      data-wolf-color={wolfTint ? wolfKey : undefined}
      className={cn(
        "flex max-h-[calc(var(--dvh)-1.5rem)] flex-col [&>*:not([data-testid=chat-bar-frame])]:shrink-0",
        docked ? "relative max-h-full min-h-0 w-full" : `fixed bottom-3 ${BAR_Z.chatBar} -translate-x-1/2`,
      )}
      style={
        {
          ...(docked ? {} : { left: geo.left, width: geo.width }),
          "--bar-frame": wolfTint ? "var(--wolf-accent)" : color,
          ...(wolfTint
            ? { ...wolfColorStyle(wolfKey), "--thread-accent": "var(--wolf-accent)", "--thread-accent-foreground": wolfAccentForeground(wolfKey) }
            : {}),
        } as CSSProperties
      }
    >
      {editNotice && (
        <div role="status" data-testid="queued-edit-notice" className="mb-1.5 rounded-lg bg-muted px-3 py-1.5 font-ui text-xs text-muted-foreground">
          {editNotice}
        </div>
      )}
      {backButton}
      {deskTree ?? <QueuedStack {...queueProps} onRemove={removeQueued} onEdit={editQueued} />}
      {/* Card surface slot: the thread's pending question cards and the last-reply peek mount here, above the input. */}
      {/* ONE frame while an ask is open (old chat bar): the wolf-colour border, rounding and progress edge belong to this wrapper; the ask and the bar below draw none of their own. */}
      <div
        data-testid="chat-bar-frame"
        data-asking={openAsk ? "true" : undefined}
        className={cn(openAsk ? "flex min-h-0 shrink flex-col overflow-hidden rounded-2xl border bg-card" : "contents")}
        style={openAsk ? { borderColor: "var(--bar-frame)" } : undefined}
      >
        <div
          data-slot="chat-bar-card-surface"
          data-testid="chat-bar-card-surface"
          className={cn("flex min-h-0 flex-col empty:hidden", openAsk ? "shrink" : "mb-2 shrink-0")}
        >
          {hasSurface && <BarCardSurface key={`${target.wolf}:${target.threadId}`} target={target} cards={cards} session={session} />}
          {hasPaged && <BarAsk wolf={target.wolf} threadId={target.threadId} />}
        </div>
        <div
          data-testid="chat-bar-lower"
          className={cn(
            "relative shrink-0",
            openAsk ? "border-t bg-muted/30" : "rounded-xl border bg-card transition-colors duration-(--motion-base) focus-within:border-(--thread-accent)",
            dropping && "ring-2 ring-(color:--thread-accent)",
          )}
          style={{
            ...(wolfTint && !openAsk ? { backgroundImage: "linear-gradient(var(--wolf-tint), var(--wolf-tint))" } : {}),
            ...(openAsk ? { borderColor: "var(--bar-frame)" } : {}),
          }}
        >
          {dropping && <DropOverlay />}
          {chipRow}
          <div className="px-2 pt-2">
            {head(compact ? <BarOverflow>{deskControls}</BarOverflow> : deskControls, false)}
            {runMeta}
          </div>
          {composer({})}
        </div>
      </div>
    </div>
  );
}

/** Full-bar drop target shown while files are dragged over the bar: dashed border in the wolf colour. */
function DropOverlay() {
  return (
    <div
      data-testid="chat-bar-drop-overlay"
      className={`pointer-events-none absolute inset-0 ${zClass.base} flex items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-(color:--thread-accent) bg-card/90 font-ui text-sm text-foreground`}
    >
      <UploadIcon aria-hidden className="size-5" />
      <span>Drop to attach</span>
    </div>
  );
}

/** The bar with the state it reads, for the shell to mount once. Draws nothing without a runtime (a standalone shell render). */
export function ChatBarHost() {
  const rt = useContext(RuntimeContext);
  if (!rt) return null;
  return (
    <AttachedThreadProvider>
      <ChatBar />
    </AttachedThreadProvider>
  );
}

/** A downward swipe of at least this many px on the sheet's handle closes it. */
const SWIPE_CLOSE_PX = 60;

/** The row of chips above the header: the running sub-agents (`lead`) and, when the eye is open, the frames the wolf showed. F17e: a frame chip names the frame; opening it waits for the frame pane. */
function ChipRow({ wolf, threadId, vizOn, lead }: { wolf: string; threadId: string; vizOn: boolean; lead: React.ReactNode }) {
  // The bar shows no frames or visual objects (the thread page keeps them): the row is the sub-agent chips, plus the chat icon that leaves the visualization mode.
  if (!lead && !vizOn) return null;
  return (
    <div
      data-testid="frame-badges"
      role="toolbar"
      aria-label="Frames"
      className="pointer-events-auto flex min-w-0 flex-nowrap items-center gap-1 overflow-x-auto overflow-y-hidden px-3 py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {lead}
      {vizOn && (
        <Hint label="Show the transcript again">
          <button
            type="button"
            data-testid="frame-badges-chat"
            aria-label="Show the chat"
            onClick={() => setVizMode(wolf, threadId, false)}
            className="flex size-7 shrink-0 items-center justify-center rounded-full border bg-card text-muted-foreground hover:bg-accent max-md:size-11"
          >
            <MessageSquareIcon className="size-4" />
          </button>
        </Hint>
      )}
    </div>
  );
}

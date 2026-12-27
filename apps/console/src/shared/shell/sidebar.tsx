"use client";
// The owner's left sidebar in the new frame (F17e-4): section links from the manifests, the thread list grouped by wolf
// (home row with the wolf's mark and presence, features indented under it, sub-agents compact beneath their thread), pinned wolves and the
// Den, search that the arrow keys walk, per-thread actions, and a footer with the update notice, notify toggle, the Pack panel and Settings. It is a flex
// sibling of the pane host, so opening it narrows the panes; collapsed it is zero wide and a floating button opens it again. A click
// navigates the FOCUSED pane through the pane controller. Data comes only from ./frame-data.
import { PackHealthBadge } from "../../systems/pack/views/health-badge";
import { PHONE_ICON_RESERVE } from "../thread/bar-icon";
import { PackPanel, usePackOpen } from "../../systems/pack/views/pack-panel";
import { ChevronDown, ChevronLeft, ChevronRight, Moon, PanelLeftClose, PanelLeftOpen, Search, Settings } from "lucide-react";
import { treeIndentClass } from "../ui/layout";
import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, MouseEvent, ReactNode } from "react";
import type { AnyThreadSummary } from "@wolfpack/protocol";
import type { NavEntry, NavGroup, SystemManifest } from "../manifest";
import { useLayout } from "../panes/pane-context";
import { useIsWide } from "../ui/use-media";
import { cn } from "../ui/cn";
import { Hint } from "../ui/hint";
import { WolfpackMark } from "../ui/wolfpack-mark";
import { ProgressRing } from "../ui/progress-ring";
import { WorkingShimmer } from "../ui/working-shimmer";
import { useBoundProgress } from "../../systems/work/hooks";
import { isVisibleThread, wolfCounts, type WolfCounts } from "../thread/thread-lists";
import { threadAccent } from "../../systems/thread/model/thread-color";
import { expandWindow, useElectronChrome, useNarrowWindow } from "./electron-chrome";
import { useFramePresence, useFrameThreadActions, useFrameThreads, useFrameWolfPrefs, type FrameWolf } from "./frame-data";
import { publishSidebar, readCollapsedWolves, readSidebarOpen, writeCollapsedWolves, writeSidebarOpen } from "./sidebar-state";
import {
  HOME_ROLE,
  NotifyToggle,
  RemoveThreadDialog,
  RowMenu,
  SectionLink,
  WOLF_DRAG,
  WolfFoldButton,
  WolfHeaderRow,
  WolfPrefsMenu,
  WolfRowBody,
  SubagentRow,
  type WolfFold,
  WolfSheet,
  useRouteDrag,
  useWolfHandle,
  wolfHex,
  type WolfMenuProps,
} from "./sidebar-parts";
import { threadScore } from "./sidebar-search";
import { TURN_STATE_EVENT, withTurnState, type TurnStateDetail } from "./turn-state";
import { NeedsYouSection } from "./needs-you-section";
import { AppUpdateRow } from "../../systems/pack/views/pack-update";
import { hideWolf, partitionWolves, showWolf, togglePinned, toggleHidden } from "./wolf-prefs";

export interface SidebarNavItem extends NavEntry {
  /** The route path, "/work". */
  path: string;
}

const GROUPS: readonly { group: NavGroup; label: string; path: string }[] = [
  { group: "threads", label: "Threads", path: "/threads" },
  { group: "work", label: "Work", path: "/work" },
  { group: "loops", label: "Loops", path: "/loops" },
  { group: "knowledge", label: "Knowledge", path: "/kb" },
  { group: "settings", label: "Settings", path: "/settings" },
];

/** The sidebar's links (Work, Loops, Knowledge, Settings), one per nav group, in group order. Each takes the icon of its group's entry of the same name (else the first). */
export function sidebarNav(systems: readonly SystemManifest[]): SidebarNavItem[] {
  const all = systems.flatMap((s) => s.nav.filter((n) => n.group !== undefined && s.routes.some((r) => r.id === n.route)));
  return GROUPS.flatMap((g) => {
    const mine = all.filter((n) => n.group === g.group);
    const entry = mine.find((n) => n.label === g.label) ?? mine[0];
    return entry ? [{ ...entry, label: g.label, path: g.path }] : [];
  });
}

/** The nav group a route path belongs to, from every nav entry's route (so /kb/entry and /memory light Knowledge). The exact path or a "/"-prefixed sub-path only: /kbx is not /kb. "/" is the home thread, so it lights Threads. */
export function groupOfPath(systems: readonly SystemManifest[], path: string): NavGroup | undefined {
  if (path === "/") return "threads";
  for (const s of systems)
    for (const n of s.nav) for (const r of s.routes) if (r.id === n.route && n.group && (path === r.path || path.startsWith(`${r.path}/`))) return n.group;
  return undefined;
}

/** The aria-current value of a nav item of `group` while `active` is the current group. One rule for the sidebar and the phone bar. */
export const isActive = (active: NavGroup | undefined, group: NavGroup | undefined): "page" | undefined =>
  group !== undefined && group === active ? "page" : undefined;

function storage(): Pick<Storage, "getItem" | "setItem"> {
  try {
    return window.localStorage;
  } catch {
    return { getItem: () => null, setItem: () => {} };
  }
}

const THREADS_PATH = "/threads";
const threadRoute = (id: string) => `${THREADS_PATH}?id=${encodeURIComponent(id)}`;
/** The closing reason a thread carries when the owner closed it (a graduation reads differently and cannot be reopened). */
const CLOSED_BY_OWNER = "Closed by you";

function metaOf(t: AnyThreadSummary): string {
  if (t.parentThreadId !== undefined) return t.agent ?? "agent";
  if (t.status === "needs-you") return "needs you";
  if (t.status === "busy") return "Working…";
  if (t.closed) return "closed";
  return t.kind === "home" ? HOME_ROLE : "";
}

interface Entry {
  t: AnyThreadSummary;
  kids: AnyThreadSummary[];
}
interface Group {
  wolf: string;
  rows: Entry[];
}

const flatOf = (gs: readonly Group[]): AnyThreadSummary[] => gs.flatMap((g) => g.rows.flatMap((r) => [r.t, ...r.kids]));

interface RowProps {
  t: AnyThreadSummary;
  active: boolean;
  selected: boolean;
  nested: boolean;
  indented: boolean;
  offline: boolean;
  dot: string | undefined;
  progress?: { done: number; total: number } | undefined;
  wolf: FrameWolf | undefined;
  counts?: WolfCounts | undefined;
  menu: WolfMenuProps | undefined;
  fold?: WolfFold | undefined;
  go: (route: string, e: MouseEvent) => void;
  /** Runs after a subagent row opens its pane (the phone list closes itself). */
  afterOpen?: () => void;
  onRemove: (t: AnyThreadSummary) => void;
  actions: ReturnType<typeof useFrameThreadActions>;
  reload: () => void;
  /** Shows a failed Close or Reopen to the owner. */
  onError: (message: string | null) => void;
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : "try again";
}

function Row({
  t,
  active,
  selected,
  nested,
  indented,
  offline,
  dot,
  progress,
  wolf,
  counts,
  menu,
  fold,
  go,
  afterOpen,
  onRemove,
  actions,
  reload,
  onError,
}: RowProps): ReactNode {
  const route = threadRoute(t.id);
  const home = t.kind === "home";
  const handle = useRouteDrag(route, useWolfHandle(home ? menu : undefined));
  const meta = metaOf(t);
  const working = t.status === "busy";
  const accent = { "--thread-accent": dot ?? "transparent" } as CSSProperties;
  const common = {
    href: `#${route}`,
    onClick: (e: MouseEvent) => go(route, e),
    "aria-current": active ? ("page" as const) : undefined,
    "data-testid": "session-row",
    "data-selected": selected || undefined,
    "data-offline": offline || undefined,
    title: offline ? "offline" : undefined,
    style: accent,
  };
  if (nested)
    return <SubagentRow t={t} route={route} active={active} selected={selected} offline={offline} dot={dot} wolf={wolf} go={go} afterOpen={afterOpen} />;
  if (home && wolf) {
    return (
      <div className={cn("group/row relative", offline && "opacity-50")} data-testid="row-wrap">
        {fold ? <WolfFoldButton wolf={wolf.name} fold={fold} /> : null}
        <a
          {...common}
          {...(handle as object)}
          className={cn(
            "relative mb-0.5 flex min-h-11 w-full items-center gap-2 rounded-lg py-2 pr-3 text-left transition-colors hover:bg-accent",
            fold ? "pl-8 max-md:pl-11" : "pl-3",
            menu && "pr-9 max-md:pr-12",
            active && "bg-accent shadow-[inset_2px_0_0_var(--thread-accent)]",
            selected && !active && "bg-accent/60 ring-1 ring-border",
          )}
        >
          {t.status === "needs-you" && !active ? (
            <span data-testid="needs-you-dot" role="img" aria-label="Needs you" className="size-2 shrink-0 rounded-full bg-primary" />
          ) : null}
          <WolfRowBody wolf={wolf} counts={counts} working={working} subtitle={meta === HOME_ROLE || !meta ? undefined : meta} />
        </a>
        {menu ? <WolfPrefsMenu {...menu} /> : null}
      </div>
    );
  }
  const feature = t.kind === "feature";
  const closed = t.closed === true || t.archived === true;
  const menuItems = feature
    ? closed
      ? [
          ...(t.closedReason === CLOSED_BY_OWNER
            ? [
                {
                  id: "reopen",
                  label: "Reopen",
                  onPick: () =>
                    void actions.reopen(t.id).then(
                      () => {
                        onError(null);
                        reload();
                      },
                      (e: unknown) => onError(`Could not reopen the thread: ${errText(e)}`),
                    ),
                },
              ]
            : []),
          { id: "remove", label: "Remove…", onPick: () => onRemove(t) },
        ]
      : [
          {
            id: "close",
            label: "Close thread",
            onPick: () =>
              void actions.close(t.id).then(
                () => {
                  onError(null);
                  reload();
                },
                (e: unknown) => onError(`Could not close the thread: ${errText(e)}`),
              ),
          },
        ]
    : [];
  return (
    <div className="group/row relative" data-testid="row-wrap">
      <a
        {...common}
        {...(handle as object)}
        className={cn(
          "relative mb-0.5 flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors hover:bg-accent",
          offline && "opacity-50",
          indented && treeIndentClass(1),
          (menuItems.length > 0 || (home && menu)) && "max-md:pr-12",
          active && "bg-accent shadow-[inset_2px_0_0_var(--thread-accent)]",
          selected && !active && "bg-accent/60 ring-1 ring-border",
        )}
      >
        {!home ? (
          <ProgressRing done={progress?.done ?? 0} total={progress?.total ?? 0} size={13}>
            <span data-testid="thread-wolf-mark" className="grid size-[13px] shrink-0 place-items-center">
              <WorkingShimmer size="inline" working={working} color={wolfHex(wolf?.color) ?? "currentColor"} />
            </span>
          </ProgressRing>
        ) : null}
        {t.status === "needs-you" && !active ? (
          <span data-testid="needs-you-dot" role="img" aria-label="Needs you" className="size-2 shrink-0 rounded-full bg-primary" />
        ) : null}
        <span className="min-w-0 grow">
          <span className="flex items-center gap-1.5 truncate font-prose">
            <span className="truncate">{t.title}</span>
          </span>
          {meta ? (
            <span data-testid="session-meta" className={`block truncate text-xs ${working ? "text-foreground" : "text-muted-foreground"}`}>
              {meta}
            </span>
          ) : null}
        </span>
      </a>
      {menuItems.length > 0 ? <RowMenu label="Thread actions" testid="row-actions" items={menuItems} /> : null}
      {home && menu ? <WolfPrefsMenu {...menu} /> : null}
    </div>
  );
}

/** Safety net for the wolves' online dots: presence.changed (and thread.changed) refresh them at once, so this only catches a missed event. Paused while the tab is hidden. */
const ROSTER_POLL_MS = 60_000;

/** `variant="phone"` is the full-screen sessions list the phone opens from More: a back button instead of the collapse control, no section links (the bottom bar has them), and it closes itself once a row opens in the visible pane. */
export function Sidebar({
  systems,
  variant = "side",
  onClose,
  onlyWolf,
}: {
  systems: readonly SystemManifest[];
  variant?: "side" | "phone" | "page";
  onClose?: () => void;
  /** Threads page `?wolf=`: show just this wolf's group, expanded. */ onlyWolf?: string;
}): ReactNode {
  const phone = variant === "phone";
  /** `page`: only the session list (search, wolf groups, Den), full width, for the Threads page. */
  const page = variant === "page";
  /** The page copy of the Pack panel shows on the phone only: at md+ the side sidebar already has one. */
  const wide = useIsWide();
  const { layout, ctl } = useLayout();
  const [open, setOpen] = useState(() => readSidebarOpen(storage()));
  const [collapsed, setCollapsed] = useState<string[]>(() => readCollapsedWolves(storage()));
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<number | null>(null);
  const packState = usePackOpen();
  const packOpen = packState[0] && (!page || !wide);
  const [denShown, setDenShown] = useState(false);
  const [denOver, setDenOver] = useState(false);
  const [sheetWolf, setSheetWolf] = useState<string | null>(null);
  const [removing, setRemoving] = useState<AnyThreadSummary | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const listBox = useRef<HTMLDivElement>(null);
  useElectronChrome();
  useEffect(() => writeSidebarOpen(storage(), open), [open]);
  const { load: threads, reload } = useFrameThreads();
  const { load: presence, reload: reloadPresence } = useFramePresence();
  const narrow = useNarrowWindow();
  // Turn state the thread page announced before the hub's list caught up: the row shows it at once; the next list read replaces it.
  const [turns, setTurns] = useState<{ base: unknown; list: TurnStateDetail[] }>({ base: null, list: [] });
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<TurnStateDetail>).detail;
      if (!d || typeof d.id !== "string") return;
      setTurns((cur) => ({ ...cur, list: [...cur.list, d] }));
      if (!d.running) void reload();
    };
    window.addEventListener(TURN_STATE_EVENT, on);
    return () => window.removeEventListener(TURN_STATE_EVENT, on);
  }, [reload]);
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible") void reloadPresence();
    };
    const t = setInterval(tick, ROSTER_POLL_MS);
    return () => clearInterval(t);
  }, [reloadPresence]);
  const { prefs, save } = useFrameWolfPrefs();
  const actions = useFrameThreadActions();
  const [actionError, setActionError] = useState<string | null>(null);
  const nav = useMemo(() => sidebarNav(systems), [systems]);
  const focused = layout.panes[layout.focus]?.route ?? "/";
  const [focusedPath, focusedQuery = ""] = focused.split("?");
  const focusedThread = new URLSearchParams(focusedQuery).get("id");
  const settings = nav.find((n) => n.group === "settings");
  const sections = nav.filter((n) => n !== settings);
  const activeGroup = groupOfPath(systems, focusedPath ?? "");
  const isFiltering = filter.trim() !== "";

  /** A plain click navigates the focused pane. A modified click (new tab) keeps the browser's own behaviour. */
  const go = (route: string, e: MouseEvent) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    ctl.navigate(layout.focus, route);
    if (phone) onClose?.();
  };
  const navTo = (route: string) => {
    ctl.navigate(layout.focus, route);
    if (phone) onClose?.();
  };

  const wolves = useMemo(() => (presence.status === "ready" ? presence.data : []), [presence]);
  const wolfByName = useMemo(() => new Map(wolves.map((w) => [w.name, w] as const)), [wolves]);
  const fetched = threads.status === "ready" ? threads.data : null;
  const all = useMemo(
    () => (fetched === null ? null : (turns.base === fetched ? turns.list : []).reduce((l, d) => withTurnState(l, d.id, d.running), fetched)),
    [fetched, turns],
  );
  useEffect(() => {
    if (fetched !== null && turns.base !== fetched) setTurns({ base: fetched, list: [] });
  }, [fetched, turns.base]);
  const groups = useMemo<Group[]>(() => {
    const list = all ?? [];
    const q = filter.trim().toLowerCase();
    const score = (t: AnyThreadSummary) => threadScore(t, q);
    const tops = list.filter((t) => t.parentThreadId === undefined && isVisibleThread(t) && (!onlyWolf || t.wolf === onlyWolf));
    const byWolf = new Map<string, AnyThreadSummary[]>();
    for (const t of tops) byWolf.set(t.wolf, [...(byWolf.get(t.wolf) ?? []), t]);
    const ranked = [...byWolf.entries()]
      .map(([wolf, rows]) => {
        const scored = [...rows.filter((t) => t.kind === "home"), ...rows.filter((t) => t.kind !== "home")].flatMap((t) => {
          const kids = list
            .filter((k) => k.parentThreadId === t.id && isVisibleThread(k) && score(k) !== null)
            .sort((a, b) => (score(b) ?? 0) - (score(a) ?? 0));
          const own = score(t);
          const best = Math.max(own ?? -1, ...kids.map((k) => score(k) ?? -1));
          return best >= 0 ? [{ t, kids, best }] : [];
        });
        // Searching puts the best match first; with no search the list keeps its order.
        const sorted =
          q === ""
            ? scored
            : scored
                .map((r, i) => ({ r, i }))
                .sort((a, b) => b.r.best - a.r.best || a.i - b.i)
                .map((x) => x.r);
        return { wolf, rows: sorted.map(({ t, kids }) => ({ t, kids })), best: Math.max(-1, ...sorted.map((r) => r.best)) };
      })
      .filter((g) => g.rows.length > 0);
    return q === ""
      ? ranked
      : ranked
          .map((g, i) => ({ g, i }))
          .sort((a, b) => b.g.best - a.g.best || a.i - b.i)
          .map((x) => x.g);
  }, [all, filter, onlyWolf]);

  const parts = useMemo(
    () => (isFiltering || onlyWolf ? { pinned: [], main: groups, hidden: [] } : partitionWolves(groups, prefs)),
    [groups, prefs, isFiltering, onlyWolf],
  );
  const counts = useMemo(() => wolfCounts(all ?? []), [all]);
  const grouped = new Set(groups.map((g) => g.wolf));
  const headers = isFiltering || onlyWolf ? [] : wolves.filter((w) => !grouped.has(w.name));
  const pinnedHeaders = headers.filter((w) => prefs.pinned.includes(w.name));
  const mainHeaders = headers.filter((w) => !prefs.pinned.includes(w.name) && !prefs.hidden.includes(w.name));
  const denHeaders = headers.filter((w) => prefs.hidden.includes(w.name));
  const denCount = new Set([...parts.hidden.map((g) => g.wolf), ...denHeaders.map((w) => w.name)]).size;
  const denBadge = (all ?? []).filter((t) => t.status === "needs-you" && prefs.hidden.includes(t.wolf)).length;
  const denOpen = denShown && !isFiltering;
  const walk = useMemo(() => [...flatOf(parts.pinned), ...flatOf(parts.main), ...(denOpen ? flatOf(parts.hidden) : [])], [parts, denOpen]);

  const menuFor = (wolf: string): WolfMenuProps => ({
    wolf,
    pinned: prefs.pinned.includes(wolf),
    hidden: prefs.hidden.includes(wolf),
    onSheet: () => setSheetWolf(wolf),
    onPin: () => save(togglePinned(prefs, wolf)),
    onHide: () => save(toggleHidden(prefs, wolf)),
  });
  const dragsWolf = (e: { dataTransfer: DataTransfer }) => Array.from(e.dataTransfer.types).includes(WOLF_DRAG);

  // Open from the keyboard shortcut (⌘⇧F): the search field takes focus even while the panel slides in.
  useEffect(() => {
    const focusSearch = () => {
      setOpen(true);
      window.requestAnimationFrame(() => searchInput.current?.focus());
    };
    const EVENT = "wolfpack:kbd-sessions-search";
    window.addEventListener(EVENT, focusSearch);
    return () => window.removeEventListener(EVENT, focusSearch);
  }, []);
  useEffect(() => {
    if (selected === null) return;
    const rowEls = listBox.current?.querySelectorAll('[data-testid="session-row"]');
    rowEls?.[Math.min(selected, Math.max(walk.length - 1, 0))]?.scrollIntoView?.({ block: "nearest" });
  }, [selected, walk.length]);

  /** The search owns the walk: arrows cycle the rows on screen (wrapping), Enter opens the walked row or the first match. */
  const onSearchKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const field = e.currentTarget;
    if (e.key === "Escape") {
      // leave the search
      e.stopPropagation();
      field.blur();
      return;
    }
    // Chords belong to the page, not to the walk.
    if (e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
    const count = walk.length;
    if (count === 0) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key as "ArrowDown" | "ArrowUp"];
    if (step !== undefined) {
      e.preventDefault();
      setSelected((cur) => (cur === null || cur >= count ? (step > 0 ? 0 : count - 1) : (cur + step + count) % count));
    } else if (e.key === "Enter") {
      const target = walk[selected !== null && selected < count ? selected : 0];
      if (!target) return;
      e.preventDefault();
      navTo(threadRoute(target.id));
      setSelected(null);
      field.blur();
    }
  };

  const boundProgress = useBoundProgress(useMemo(() => (all ?? []).flatMap((t) => (t.boundWorkItem ? [t.boundWorkItem] : [])), [all]));
  const wolfOf = (name: string): FrameWolf | undefined => wolfByName.get(name);
  const renderGroup = (g: Group): ReactNode[] => {
    const w = wolfOf(g.wolf);
    const hasHome = g.rows.some((r) => r.t.kind === "home");
    const folded = !isFiltering && !onlyWolf && collapsed.includes(g.wolf);
    const toggle = () => {
      const next = folded ? collapsed.filter((n) => n !== g.wolf) : [...collapsed, g.wolf];
      setCollapsed(next);
      writeCollapsedWolves(storage(), next);
    };
    const fold: WolfFold | undefined = isFiltering || onlyWolf ? undefined : { expanded: !folded, onToggle: toggle };
    const head =
      w && !hasHome ? (
        <WolfHeaderRow key={`wolf-header-${g.wolf}`} wolf={w} counts={counts.get(w.name)} menu={isFiltering ? undefined : menuFor(g.wolf)} fold={fold} />
      ) : null;
    const lead = head ? [head] : [];
    const homeId = g.rows.find((r) => r.t.kind === "home")?.t.id;
    const visible = folded ? g.rows.filter((r) => r.t.id === homeId) : g.rows;
    return [
      ...lead,
      ...visible.flatMap(({ t, kids }) => {
        const own = threadAccent(t.id, t.settings?.color).hex;
        const row = (x: AnyThreadSummary, nested: boolean) => (
          <Row
            key={x.id}
            t={x}
            nested={nested}
            indented={!nested}
            active={focusedPath === THREADS_PATH && focusedThread === x.id}
            selected={selected !== null && walk[selected]?.id === x.id}
            offline={w ? !w.online : false}
            dot={nested ? own : threadAccent(x.id, x.settings?.color).hex}
            progress={x.boundWorkItem ? boundProgress.get(x.boundWorkItem) : undefined}
            wolf={w}
            counts={counts.get(g.wolf)}
            menu={x.kind === "home" && !isFiltering ? menuFor(g.wolf) : undefined}
            fold={x.kind === "home" ? fold : undefined}
            go={go}
            afterOpen={() => {
              if (phone) onClose?.();
            }}
            onRemove={setRemoving}
            actions={actions}
            reload={() => void reload()}
            onError={setActionError}
          />
        );
        return [row(t, false), ...(folded ? [] : kids.map((k) => row(k, true)))];
      }),
    ];
  };
  const header = (w: FrameWolf) => <WolfHeaderRow key={`wolf-header-${w.name}`} wolf={w} counts={counts.get(w.name)} menu={menuFor(w.name)} />;

  // A narrow desktop window closes the sidebar without touching the owner's choice; it comes back when the window widens.
  const shown = phone || page || (open && !narrow);
  const openSidebar = () => {
    setOpen(true);
    if (narrow) expandWindow();
  };
  const phoneOrPage = phone || page;
  // Tell the pane headers when the desktop sidebar is collapsed (the macOS app hosts the open toggle in the first header).
  const openRef = useRef(openSidebar);
  openRef.current = openSidebar;
  // Only the desktop instance publishes; its cleanup resets the share on unmount or when it turns into a phone/page variant.
  useEffect(() => {
    if (phoneOrPage) return;
    publishSidebar({ shown, open: () => openRef.current() });
    return () => publishSidebar({ shown: true, open: () => {} });
  }, [shown, phoneOrPage]);
  if (!shown) {
    return (
      <>
        <aside aria-label="Sessions" aria-hidden="true" data-testid="sidebar" data-open="false" className="hidden w-0 shrink-0 overflow-hidden md:block" />
        <span className="wp-no-drag wp-closed-toggle fixed left-2 top-2 z-30 hidden md:block">
          <Hint label="Open sidebar" side="right">
            <button
              type="button"
              aria-label="Open sidebar"
              aria-expanded={false}
              onClick={openSidebar}
              className="hit-area flex size-9 items-center justify-center rounded-md border border-border bg-background/90 text-muted-foreground hover:bg-accent"
            >
              <PanelLeftOpen className="size-4" aria-hidden="true" />
            </button>
          </Hint>
        </span>
      </>
    );
  }
  // Phone Threads page: <main> scrolls it, so the aside grows with its content and keeps the tab bar clear itself.
  const phonePage = page && !wide;
  // Folded, the Den sticks on top of the Pack footer (3.5rem: its p-2 top, row and mb-1, then the icon's reserve); open, it can be tall and stays in flow.
  const stickyDen = phonePage && !packOpen && !denOpen;
  const empty = all !== null && parts.pinned.length + parts.main.length + parts.hidden.length === 0 && headers.length === 0;
  return (
    <aside
      aria-label="Sessions"
      data-testid={phone ? "sidebar-phone" : page ? "sidebar-page" : "sidebar"}
      data-open="true"
      style={phonePage ? { paddingBottom: "var(--tab-bar-h)" } : undefined}
      className={
        page
          ? cn("flex min-h-full w-full min-w-0 flex-col", phonePage ? "flex-none" : "flex-1")
          : phone
            ? "fixed inset-0 z-40 flex h-viewport flex-col bg-background pt-safe pb-safe md:hidden"
            : "hidden h-viewport w-72 shrink-0 flex-col border-r border-border bg-background md:sticky md:top-0 md:flex md:self-start"
      }
    >
      {page ? null : phone ? (
        <div className="flex items-center gap-2 border-b border-border px-2 py-1">
          <button
            type="button"
            data-testid="sessions-back"
            aria-label="Back"
            onClick={onClose}
            className="flex min-h-11 items-center gap-1 rounded-md px-2 text-sm hover:bg-accent"
          >
            <ChevronLeft className="size-4" aria-hidden="true" />
            Back
          </button>
          <span className="text-xs uppercase tracking-widest text-muted-foreground/70">Sessions</span>
        </div>
      ) : (
        <div className="wp-drag wp-lights-gutter flex items-center justify-between gap-2 px-4 py-3">
          <Hint label="Home" side="right">
            <a
              href="#/"
              onClick={(e) => go("/", e)}
              aria-label="Home"
              className="wp-no-drag hit-area flex size-9 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-accent"
            >
              <WolfpackMark className="size-6 shrink-0" />
            </a>
          </Hint>
          <Hint label="Close sidebar">
            <button
              type="button"
              aria-label="Close sidebar"
              aria-expanded
              onClick={() => setOpen(false)}
              className="wp-no-drag flex min-h-11 min-w-11 items-center justify-center rounded-md hover:bg-accent"
            >
              <PanelLeftClose className="size-4" aria-hidden="true" />
            </button>
          </Hint>
        </div>
      )}
      {phone || page ? null : (
        <nav aria-label="Sections" className="mx-3 mb-2 flex flex-col gap-1.5">
          {sections.map((n) => (
            <SectionLink key={n.path} path={n.path} label={n.label} icon={n.icon} current={isActive(activeGroup, n.group)} go={go} />
          ))}
        </nav>
      )}
      <div className={cn("mx-3 mb-2 mt-2 items-center gap-2 text-xs", packOpen ? "hidden" : "flex")}>
        <span className="uppercase tracking-widest text-muted-foreground/70">Sessions</span>
        <label className="relative min-w-0 grow">
          <input
            ref={searchInput}
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
              setSelected(null);
            }}
            onKeyDown={onSearchKey}
            aria-controls="session-list"
            data-testid="session-search"
            aria-label="Search sessions"
            placeholder="Search…"
            className="h-6 w-full rounded-sm border border-border bg-background pl-6 text-xs placeholder:text-muted-foreground/60"
          />
          <Search aria-hidden="true" className="pointer-events-none absolute left-1.5 top-1/2 size-3 -translate-y-1/2 text-muted-foreground/70" />
        </label>
      </div>
      <div
        ref={listBox}
        id="session-list"
        className={packOpen ? "hidden" : cn("flex grow flex-col p-2", !page && "overflow-y-auto")}
        onDragOver={(e) => {
          if (dragsWolf(e)) e.preventDefault();
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDenOver(false);
        }}
        onDragEnd={() => setDenOver(false)}
        onDrop={(e) => {
          setDenOver(false);
          const w = e.dataTransfer.getData(WOLF_DRAG);
          if (!w) return;
          e.preventDefault();
          save(showWolf(prefs, w));
        }}
      >
        {threads.status === "loading" || threads.status === "idle" ? (
          <p className="px-2 py-4 text-sm text-muted-foreground">Loading…</p>
        ) : threads.status === "error" ? (
          <p role="alert" className="px-2 py-4 text-sm text-red-600 dark:text-red-400">
            {threads.message}
          </p>
        ) : empty ? (
          <p className="px-2 py-4 text-sm text-muted-foreground">{isFiltering ? "No sessions match." : "No sessions yet."}</p>
        ) : (
          <>
            {isFiltering ? null : <NeedsYouSection />}
            {parts.pinned.length > 0 || pinnedHeaders.length > 0 ? (
              <>
                <div data-testid="pinned-label" className="px-3 py-1 text-xs uppercase tracking-widest text-muted-foreground/70">
                  Pinned
                </div>
                {parts.pinned.flatMap(renderGroup)}
                {pinnedHeaders.map(header)}
              </>
            ) : null}
            {parts.main.flatMap(renderGroup)}
            {mainHeaders.map(header)}
          </>
        )}
        {!isFiltering && all !== null ? (
          <div
            data-testid="den"
            onDragOver={(e) => {
              if (dragsWolf(e)) {
                e.preventDefault();
                setDenOver(true);
              }
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDenOver(false);
            }}
            onDrop={(e) => {
              setDenOver(false);
              const w = e.dataTransfer.getData(WOLF_DRAG);
              if (!w) return;
              e.preventDefault();
              e.stopPropagation();
              save(hideWolf(prefs, w));
            }}
            className={cn(
              page ? "mt-auto pt-2" : "sticky bottom-0 mt-auto shrink-0 bg-background",
              stickyDen && "sticky z-10 bg-background",
              "rounded-xl border border-border/60 transition-[background-color,box-shadow] duration-200 motion-reduce:transition-none",
              denOver && "bg-accent ring-2 ring-ring",
            )}
            style={stickyDen ? { bottom: `calc(3.5rem + ${PHONE_ICON_RESERVE})` } : undefined}
          >
            <Hint label="Den: drop a wolf here to hide it" side="right" block>
              <button
                type="button"
                data-testid="den-toggle"
                aria-expanded={denOpen}
                onClick={() => setDenShown((v) => !v)}
                className="flex min-h-11 w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm text-muted-foreground hover:bg-accent"
              >
                {denOpen ? <ChevronDown className="size-3" aria-hidden="true" /> : <ChevronRight className="size-3" aria-hidden="true" />}
                <Moon className="size-4" aria-hidden="true" />
                <span>Den</span>
                {denCount > 0 ? (
                  <span data-testid="den-count" className="text-xs">
                    {denCount}
                    <span className="sr-only"> wolves in Den</span>
                  </span>
                ) : null}
                {denBadge > 0 ? (
                  <span data-testid="den-badge" className="ml-auto rounded-full bg-primary px-1.5 text-xs font-medium text-primary-foreground">
                    {denBadge}
                    <span className="sr-only"> need you</span>
                  </span>
                ) : null}
              </button>
            </Hint>
            {denOpen ? (
              <div className="px-1 pb-1.5">
                {parts.hidden.flatMap(renderGroup)}
                {denHeaders.map(header)}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      {page && !wide ? (
        // Folded, the row is stuck above the floating chat icon: main scrolls (and a banner makes even a short list scroll), so in flow it would pass under it.
        <div
          className={cn("p-2", packOpen ? "flex min-h-0 grow flex-col" : "sticky bottom-0 z-10 bg-background")}
          style={{ paddingBottom: PHONE_ICON_RESERVE }}
        >
          <PackPanel state={packState} fill />
        </div>
      ) : null}
      {sheetWolf !== null ? (
        <WolfSheet
          wolf={sheetWolf}
          inDen={prefs.hidden.includes(sheetWolf)}
          onToggle={() => {
            save(prefs.hidden.includes(sheetWolf) ? showWolf(prefs, sheetWolf) : hideWolf(prefs, sheetWolf));
            setSheetWolf(null);
          }}
          onClose={() => setSheetWolf(null)}
        />
      ) : null}
      {removing ? (
        <RemoveThreadDialog
          wolf={removing.wolf}
          title={removing.title}
          onCancel={() => setRemoving(null)}
          onConfirm={async () => {
            await actions.remove(removing.id);
            setRemoving(null);
            if (focusedThread === removing.id) navTo(THREADS_PATH);
            void reload();
          }}
        />
      ) : null}
      {actionError ? (
        <div role="alert" className="mx-3 mb-1 flex shrink-0 items-start gap-2 rounded-md bg-destructive/10 px-2 py-1.5 text-xs text-destructive">
          <span className="grow">{actionError}</span>
          <button type="button" onClick={() => setActionError(null)} className="min-h-11 shrink-0 px-2 underline md:min-h-0 md:px-0">
            Dismiss
          </button>
        </div>
      ) : null}
      {page ? null : (
        <div className={cn("px-3 pb-3 pt-2", packOpen ? "flex min-h-0 grow flex-col" : "shrink-0")}>
          <AppUpdateRow />
          <NotifyToggle />
          <PackPanel state={packState} fill />
          {settings && !phone ? (
            <Hint label="Settings" side="right" block>
              <a
                href={`#${settings.path}`}
                onClick={(e) => go(settings.path, e)}
                aria-current={isActive(activeGroup, "settings")}
                className="flex min-h-11 w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground aria-[current=page]:bg-accent aria-[current=page]:text-foreground"
              >
                <Settings className="size-3" aria-hidden="true" />
                {settings.label}
                <PackHealthBadge />
              </a>
            </Hint>
          ) : null}
        </div>
      )}
    </aside>
  );
}

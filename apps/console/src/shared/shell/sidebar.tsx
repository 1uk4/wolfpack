"use client";
// The owner's left sidebar; a click navigates the focused pane, and data comes only from ./frame-data.
import { PackHealthBadge } from "../../systems/pack/views/health-badge";
import { PHONE_ICON_RESERVE } from "../thread/bar-icon";
import { ChevronLeft, PanelLeftClose, PanelLeftOpen, Search, Server, Settings } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Dispatch, MouseEvent, ReactNode, SetStateAction } from "react";
import type { AnyThreadSummary } from "@wolfpack/protocol";
import type { NavEntry, NavGroup, SystemManifest } from "../manifest";
import { useLayout } from "../panes/pane-context";
import { useRuntime } from "../app/app";
import { useSlotViews } from "../slots";
import { groupByMachine, type SidebarMachine } from "../pack/machine-groups";
import { useMachinesShown } from "../pack/machines-pref";
import { wolfLink, type WolfLink } from "../thread/thread-state";
import { useIsWide } from "../ui/use-media";
import { cn } from "../ui/cn";
import { Hint } from "../ui/hint";
import { WolfpackMark } from "../ui/wolfpack-mark";
import { useBoundProgress } from "../../systems/work/hooks";
import { wolfCounts } from "../thread/thread-lists";
import { threadAccent } from "../../systems/thread/model/thread-color";
import { expandWindow, useElectronChrome, useNarrowWindow } from "./electron-chrome";
import { useFramePresence, useFrameThreadActions, useFrameThreads, useFrameWolfPrefs, type FrameWolf } from "./frame-data";
import { COLLAPSED_KEY, COLLAPSED_MACHINES_KEY, COLLAPSED_THREADS_KEY, publishSidebar, readCollapsed, readSidebarOpen, writeCollapsed, writeSidebarOpen } from "./sidebar-state";
import { NotifyToggle, RemoveThreadDialog, SectionLink, WOLF_DRAG, WolfHeaderRow, type WolfFold, WolfSheet, type WolfMenuProps } from "./sidebar-parts";
import { Den, dragsWolf } from "./sidebar/den";
import { MachineRow } from "./sidebar/machine-row";
import { SubagentRow } from "./sidebar/helper-row";
import { markFailureSeen, useSeenFailures } from "./seen-failures";
import { sumAttention } from "../thread/attention";
import { failedOf, wolfAttention } from "./sidebar/wolf-attention";
import { useRowStates } from "./sidebar/use-row-states";
import { stateDemo } from "./sidebar/state-demo";
import { Row, THREADS_PATH, threadRoute } from "./sidebar/thread-row";
import { groupThreads, type Entry, type Group } from "./sidebar/groups";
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
  /** The page copy of the footer shows on the phone only: at md+ the side sidebar already has one. */
  const wide = useIsWide();
  const { layout, ctl } = useLayout();
  const [open, setOpen] = useState(() => readSidebarOpen(storage()));
  const [collapsed, setCollapsed] = useState<string[]>(() => readCollapsed(storage(), COLLAPSED_KEY));
  const [foldedThreads, setFoldedThreads] = useState<string[]>(() => readCollapsed(storage(), COLLAPSED_THREADS_KEY));
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<number | null>(null);
  const prefsClient = useRuntime().client.prefs;
  const MachinesFeed = useSlotViews(prefsClient, "sidebar.machines")[0];
  const Meters = useSlotViews(prefsClient, "sidebar.machine")[0];
  const WolfSlot = useSlotViews(prefsClient, "sidebar.wolf")[0];
  const Footer = useSlotViews(prefsClient, "sidebar.footer")[0];
  const [machinesOn, toggleMachines] = useMachinesShown();
  const [machines, setMachines] = useState<SidebarMachine[] | null>(null);
  const [foldedMachines, setFoldedMachines] = useState<string[]>(() => readCollapsed(storage(), COLLAPSED_MACHINES_KEY));
  const [denShown, setDenShown] = useState(false);
  const [dragging, setDragging] = useState(false);
  const dragTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const endDrag = () => {
    clearTimeout(dragTimer.current);
    setDragging(false);
  };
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

  const wolves = useMemo(() => (presence.status === "ready" ? [...presence.data, ...stateDemo().wolves] : []), [presence]);
  const wolfByName = useMemo(() => new Map(wolves.map((w) => [w.name, w] as const)), [wolves]);
  const fetched = threads.status === "ready" ? threads.data : null;
  const all = useMemo(
    () =>
      fetched === null
        ? null
        : [...(turns.base === fetched ? turns.list : []).reduce((l, d) => withTurnState(l, d.id, d.running), fetched), ...stateDemo().threads],
    [fetched, turns],
  );
  useEffect(() => {
    if (fetched !== null && turns.base !== fetched) setTurns({ base: fetched, list: [] });
  }, [fetched, turns.base]);
  const seenFailures = useSeenFailures();
  const groups = useMemo(() => groupThreads(all ?? [], filter, onlyWolf, seenFailures), [all, filter, onlyWolf, seenFailures]);
  const openId = focusedPath === THREADS_PATH ? focusedThread : null;
  useEffect(() => {
    const open = all?.find((t) => t.id === openId);
    if (open) markFailureSeen(open);
  }, [openId, all]);
  const lineOf = useRowStates(fetched, wolfByName, reload);
  const needs = (t: AnyThreadSummary) => lineOf(t)?.kind === "needs-you";
  const errored = (t: AnyThreadSummary) => lineOf(t)?.kind === "errored";
  const belowWolf = (g: Group) => {
    if (!wolfFolded(g.wolf)) return undefined;
    const total = wolfAttention(g, wolfByName.get(g.wolf), needs, errored);
    const home = g.rows.filter((r) => r.t.kind === "home").map((r) => r.t);
    return { ...total, needsYou: total.needsYou - home.filter(needs).length, errored: total.errored - home.filter(errored).length, offline: 0 };
  };

  const parts = isFiltering || onlyWolf ? { pinned: [], main: groups, hidden: [] } : partitionWolves(groups, prefs);
  const counts = useMemo(() => wolfCounts(all ?? []), [all]);
  const grouped = new Set(groups.map((g) => g.wolf));
  const headers = isFiltering || onlyWolf ? [] : wolves.filter((w) => !grouped.has(w.name));
  const pinnedHeaders = headers.filter((w) => prefs.pinned.includes(w.name));
  const mainHeaders = headers.filter((w) => !prefs.pinned.includes(w.name) && !prefs.hidden.includes(w.name));
  const denHeaders = headers.filter((w) => prefs.hidden.includes(w.name));
  const denCount = new Set([...parts.hidden.map((g) => g.wolf), ...denHeaders.map((w) => w.name)]).size;
  const denBadge = (all ?? []).filter((t) => needs(t) && prefs.hidden.includes(t.wolf)).length;
  const denOpen = denShown && !isFiltering;
  const wolfFolded = (wolf: string) => !isFiltering && !onlyWolf && collapsed.includes(wolf);
  /** The rows on screen: a folded wolf keeps only its home row, a folded thread drops its helpers. */
  const onScreen = (g: Group): Entry[] =>
    wolfFolded(g.wolf)
      ? g.rows.filter((r) => r.t.kind === "home").map((r) => ({ ...r, kids: [] }))
      : g.rows.map((r) => (!isFiltering && r.t.kind !== "home" && foldedThreads.includes(r.t.id) ? { ...r, kids: [] } : r));
  /** The list above the Den, pinned wolves first; a wolf with no thread has only its header. */
  const listed: { wolf: string; group?: Group; head?: FrameWolf }[] = [
    ...parts.pinned.map((group) => ({ wolf: group.wolf, group })),
    ...pinnedHeaders.map((head) => ({ wolf: head.name, head })),
    ...parts.main.map((group) => ({ wolf: group.wolf, group })),
    ...mainHeaders.map((head) => ({ wolf: head.name, head })),
  ];
  const linkOf = (m: SidebarMachine): WolfLink => {
    if (m.online) return "online";
    const updating = m.wolves.some((name) => {
      const w = wolfByName.get(name);
      return w !== undefined && wolfLink(w, Date.now()) === "updating";
    });
    return updating ? "updating" : "offline";
  };
  const byMachine =
    machinesOn && machines !== null && !isFiltering && !onlyWolf
      ? groupByMachine(
          machines.map((m) => ({ ...m, updating: linkOf(m) === "updating" })),
          listed,
          (i) => i.wolf,
        )
      : null;
  const machineFolded = (m: SidebarMachine | null) => m !== null && foldedMachines.includes(m.id);
  const listedGroups = byMachine
    ? byMachine.filter((b) => !machineFolded(b.machine)).flatMap((b) => b.items.flatMap((i) => (i.group ? [i.group] : [])))
    : [...parts.pinned, ...parts.main];
  const walk = [...listedGroups, ...(denOpen ? parts.hidden : [])].flatMap((g) => onScreen(g).flatMap((r) => [r.t, ...r.kids]));
  const flip = (key: string, set: Dispatch<SetStateAction<string[]>>, id: string) =>
    set((list) => {
      const next = list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
      writeCollapsed(storage(), key, next);
      return next;
    });

  const menuFor = (wolf: string): WolfMenuProps => ({
    wolf,
    pinned: prefs.pinned.includes(wolf),
    hidden: prefs.hidden.includes(wolf),
    onSheet: () => setSheetWolf(wolf),
    onPin: () => save(togglePinned(prefs, wolf)),
    onHide: () => save(toggleHidden(prefs, wolf)),
  });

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
      markFailureSeen(target);
      navTo(threadRoute(target.id));
      setSelected(null);
      field.blur();
    }
  };

  const boundProgress = useBoundProgress(useMemo(() => (all ?? []).flatMap((t) => (t.boundWorkItem ? [t.boundWorkItem] : [])), [all]));
  const wolfOf = (name: string): FrameWolf | undefined => wolfByName.get(name);
  /** With machines on a wolf shows its own figures; off, its machine's load ring. */
  const wolfExtras = (wolf: string): { figures?: ReactNode; ring?: ReactNode } => {
    if (!WolfSlot) return {};
    return machinesOn ? { figures: <WolfSlot wolf={wolf} show="meta" /> } : { ring: <WolfSlot wolf={wolf} show="ring" /> };
  };
  const renderGroup = (g: Group): ReactNode[] => {
    const w = wolfOf(g.wolf);
    const hasHome = g.rows.some((r) => r.t.kind === "home");
    const under = g.rows.some((r) => r.t.kind !== "home" || r.kids.length > 0);
    const fold: WolfFold | undefined =
      isFiltering || onlyWolf || !under ? undefined : { expanded: !wolfFolded(g.wolf), onToggle: () => flip(COLLAPSED_KEY, setCollapsed, g.wolf) };
    const active = (x: AnyThreadSummary) => focusedPath === THREADS_PATH && focusedThread === x.id;
    const shownRows = onScreen(g);
    const visible = new Set(shownRows.flatMap((r) => [r.t, ...r.kids]).map((x) => x.id));
    const isHidden = (x: AnyThreadSummary) => active(x) && !visible.has(x.id);
    const hides = (r: Entry) => r.kids.some(isHidden);
    const holds = (t: AnyThreadSummary) =>
      wolfFolded(g.wolf) && t.kind === "home" ? g.rows.some((r) => isHidden(r.t) || hides(r)) : g.rows.some((r) => r.t.id === t.id && hides(r));
    const head =
      w && !hasHome ? (
        <WolfHeaderRow
          key={`wolf-header-${g.wolf}`}
          wolf={w}
          counts={counts.get(w.name)}
          menu={isFiltering ? undefined : menuFor(g.wolf)}
          fold={fold}
          below={belowWolf(g)}
          {...wolfExtras(g.wolf)}
          holds={g.rows.some((r) => isHidden(r.t) || hides(r))}
        />
      ) : null;
    const picked = (x: AnyThreadSummary) => selected !== null && walk[selected]?.id === x.id;
    const offline = w ? !w.online : false;
    return [
      ...(head ? [head] : []),
      ...shownRows.flatMap(({ t, kids, helpers, running }) => {
        const own = threadAccent(t.id, t.settings?.color).hex;
        const threadFold: WolfFold | undefined =
          isFiltering || helpers === 0
            ? undefined
            : { expanded: !foldedThreads.includes(t.id), onToggle: () => flip(COLLAPSED_THREADS_KEY, setFoldedThreads, t.id) };
        return [
          <Row
            key={t.id}
            t={t}
            active={active(t)}
            holds={holds(t)}
            selected={picked(t)}
            offline={offline}
            dot={own}
            progress={t.boundWorkItem ? boundProgress.get(t.boundWorkItem) : undefined}
            wolf={w}
            counts={counts.get(g.wolf)}
            menu={t.kind === "home" && !isFiltering ? menuFor(g.wolf) : undefined}
            fold={t.kind === "home" ? fold : threadFold}
            running={t.kind === "home" ? 0 : running}
            line={lineOf(t)}
            {...(t.kind === "home" ? wolfExtras(g.wolf) : {})}
            below={
              t.kind === "home"
                ? belowWolf(g)
                : !isFiltering && foldedThreads.includes(t.id)
                  ? sumAttention([failedOf(g.rows.find((r) => r.t.id === t.id)?.kids ?? [])])
                  : undefined
            }
            go={go}
            onRemove={setRemoving}
            actions={actions}
            reload={() => void reload()}
            onError={setActionError}
          />,
          ...kids.map((k) => (
            <SubagentRow
              key={k.id}
              t={k}
              route={threadRoute(k.id)}
              active={active(k)}
              selected={picked(k)}
              offline={offline}
              dot={own}
              wolf={w}
              afterOpen={() => {
                if (phone) onClose?.();
              }}
            />
          )),
        ];
      }),
    ];
  };
  const header = (w: FrameWolf) => (
    <WolfHeaderRow key={`wolf-header-${w.name}`} wolf={w} counts={counts.get(w.name)} menu={menuFor(w.name)} {...wolfExtras(w.name)} />
  );
  const renderItem = (i: (typeof listed)[number]): ReactNode[] => (i.group ? renderGroup(i.group) : i.head ? [header(i.head)] : []);
  const renderMachine = ({ machine, items }: NonNullable<typeof byMachine>[number]): ReactNode => {
    const rows = items.map((i) => <div key={i.wolf}>{renderItem(i)}</div>);
    if (!machine)
      return (
        <div key="no-machine" className="mt-3">
          {rows}
        </div>
      );
    const folded = machineFolded(machine);
    const link = linkOf(machine);
    const total = sumAttention(items.map((i) => wolfAttention(i.group, wolfByName.get(i.wolf), needs, errored)));
    return (
      <div key={machine.id}>
        <MachineRow
          machine={machine}
          link={link}
          folded={folded}
          onToggle={() => flip(COLLAPSED_MACHINES_KEY, setFoldedMachines, machine.id)}
          holds={folded && focusedPath === THREADS_PATH && items.some((i) => i.group?.rows.some((r) => [r.t, ...r.kids].some((t) => t.id === focusedThread)))}
          // The machine's own Offline label already covers its wolves.
          below={folded ? { ...total, offline: link === "offline" ? 0 : total.offline } : undefined}
          Meters={Meters}
        />
        {folded ? null : <div className="ml-2.5">{rows}</div>}
      </div>
    );
  };

  // A narrow desktop window closes the sidebar without touching the owner's choice; it comes back when the window widens.
  const shown = phone || page || (open && !narrow);
  // The machine list is reported only while its feed is mounted: drop it with the feed rather than show it stale.
  useEffect(() => {
    if (!shown) setMachines(null);
  }, [shown]);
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
  const wolvesOnline = wolves.filter((w) => w.online).length;
  const empty = all !== null && parts.pinned.length + parts.main.length + parts.hidden.length === 0 && headers.length === 0 && !byMachine?.length;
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
      {MachinesFeed ? <MachinesFeed watch={machinesOn && !isFiltering && !onlyWolf} onChange={setMachines} /> : null}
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
      <div className="mx-3 mb-2 mt-2 flex items-center gap-2 text-xs">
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
        {MachinesFeed ? (
          <Hint label="Show machines">
            <button
              type="button"
              aria-label="Show machines"
              aria-pressed={machinesOn}
              onClick={toggleMachines}
              className="flex size-[34px] shrink-0 items-center justify-center rounded-md border border-border text-muted-foreground hover:bg-accent aria-pressed:border-primary aria-pressed:bg-primary/10 aria-pressed:text-primary max-md:size-11"
            >
              <Server className="size-4" aria-hidden="true" />
            </button>
          </Hint>
        ) : null}
      </div>
      <div
        ref={listBox}
        id="session-list"
        className={cn("flex grow flex-col p-2", !page && "overflow-y-auto")}
        onDragStart={(e) => {
          // A layout change inside dragstart can cancel the drag, so the Den appears a tick later.
          if (!dragsWolf(e)) return;
          dragTimer.current = setTimeout(() => setDragging(true), 0);
          // React never hears the dragend of a row that unmounted mid-drag.
          e.target.addEventListener("dragend", endDrag, { once: true });
        }}
        onDragOver={(e) => {
          if (dragsWolf(e)) e.preventDefault();
        }}
        onDragEnd={endDrag}
        onDrop={(e) => {
          endDrag();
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
            {byMachine ? (
              byMachine.map(renderMachine)
            ) : (
              <>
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
          </>
        )}
        {!isFiltering && all !== null && (dragging || denCount > 0) ? (
          <Den
            count={denCount}
            needYou={denBadge}
            open={denOpen}
            onToggle={() => setDenShown((v) => !v)}
            onDropWolf={(w) => {
              setDragging(false);
              save(hideWolf(prefs, w));
            }}
            dragging={dragging}
          >
            {parts.hidden.flatMap(renderGroup)}
            {denHeaders.map(header)}
          </Den>
        ) : null}
      </div>
      {page && !wide && Footer ? (
        // Stuck above the floating chat icon: main scrolls (and a banner makes even a short list scroll), so in flow it would pass under it.
        <div className="sticky bottom-0 z-10 bg-background p-2" style={{ paddingBottom: PHONE_ICON_RESERVE }}>
          <Footer online={wolvesOnline} total={wolves.length} />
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
        <div className="shrink-0 px-3 pb-3 pt-2">
          <AppUpdateRow />
          <NotifyToggle onOpen={phone ? onClose : undefined} />
          {Footer ? <Footer online={wolvesOnline} total={wolves.length} /> : null}
          {settings && !phone ? (
            <Hint label="Settings" side="right" block>
              <SectionLink path={settings.path} label={settings.label} icon={Settings} current={isActive(activeGroup, "settings")} go={go}>
                <PackHealthBadge />
              </SectionLink>
            </Hint>
          ) : null}
        </div>
      )}
    </aside>
  );
}

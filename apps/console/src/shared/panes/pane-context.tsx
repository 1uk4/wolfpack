"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { SystemManifest } from "../manifest";
import { PAIR_PATH } from "../shell/hash-router";
import { openAt, backInPane, closePane, focusPane, navigateInPane, openInOther, setFull, setRatio, singlePane, swapPanes, type Layout } from "./layout";
import { resolvePaneRoute } from "./resolve";
import { initialLayout, saveLayout } from "./store";
import { loadOverrides, ratioForOpen } from "./width";
import { formatLayout, MULTI_PREFIX, parseLayout } from "./url";

/**
 * Pane state (work-wolfpack-J2WAexm). One Layout lives in the provider. The URL hash is its public form (`formatLayout`),
 * localStorage its per-browser memory. Every history entry the provider writes carries `history.state = {wolfpackLayout: true}`;
 * that is how a back/forward traversal (restore the whole layout) is told from a view setting `location.hash` itself (navigate the focused pane).
 */

/** What a click on a link does. See `linkMode`. */
export type LinkMode = "self" | "other";

/**
 * The link rule. A link clicked in a page opens where that page's route says (`RouteDef.linkTarget`).
 * Without it: a link to a page of ANOTHER system opens in the other pane (chat beside work, knowledge beside chat),
 * a link inside the same system (list to detail) navigates the same pane. The pair page, the root and unknown paths always navigate in place.
 */
export function linkMode(fromRoute: string, toRoute: string, systems: readonly SystemManifest[]): LinkMode {
  const to = resolvePaneRoute(toRoute, systems);
  if (to.kind !== "route") return "self";
  const from = resolvePaneRoute(fromRoute, systems);
  if (from.kind !== "route") return "self";
  if (from.route.path === to.route.path) return "self";
  return from.route.linkTarget ?? (from.system !== to.system ? "other" : "self");
}

export interface PaneController {
  navigate(i: number, route: string): void;
  /** A link clicked in pane `i`: applies the link rule. */
  link(i: number, route: string): void;
  openInOther(i: number, route: string): void;
  /** A route dropped on the main area: see `openAt`. */
  openAt(side: "left" | "right", route: string): void;
  back(i: number): void;
  close(i: number): void;
  full(i: number, on: boolean): void;
  swap(): void;
  focus(i: number): void;
  setRatio(ratio: number): void;
}

interface LayoutValue {
  layout: Layout;
  ctl: PaneController;
}

const LayoutContext = createContext<LayoutValue | null>(null);
const PaneIndexContext = createContext<number | null>(null);

/** The controller of the mounted provider, for plain functions (`goTo`) that have no hook. Null without a provider. */
let active: { ctl: PaneController; focused: () => number } | null = null;

/** Opens `route` as a link from the focused pane. False when no provider is mounted (the caller sets the hash itself). */
export function linkFromFocused(route: string): boolean {
  if (!active) return false;
  active.ctl.link(active.focused(), route);
  return true;
}

/** Opens `route` in a pane beside the focused one, whatever the link rule says. False when no provider is mounted. */
export function openBesideFocused(route: string): boolean {
  if (!active) return false;
  active.ctl.openInOther(active.focused(), route);
  return true;
}

/** openInOther, and a pane that is new shows beside its opener: a single pane starts full screen, and a link must not hide the page it came from. */
function openBeside(l: Layout, from: number, route: string, ratioOf?: (route: string) => number): Layout {
  const next = openInOther(l, from, route);
  if (l.panes.length >= next.panes.length) return next;
  // A new second pane: its split comes from the new view's default width (Settings override, then manifest, then 50%).
  return setRatio(setFull(next, null), ratioOf ? ratioOf(route) : next.ratio);
}

/** The width the panes share: the host element when mounted, else the window. */
function paneArea(): number {
  return document.querySelector<HTMLElement>('[data-testid="pane-host"]')?.clientWidth || window.innerWidth;
}

const MARK = { wolfpackLayout: true };

function keepHistory(cur: Layout, next: Layout): Layout {
  return { ...next, panes: next.panes.map((p, k) => (cur.panes[k]?.route === p.route ? { ...p, id: cur.panes[k]!.id, history: cur.panes[k]!.history } : p)) };
}

function hashStorage(): Pick<Storage, "getItem" | "setItem" | "removeItem"> {
  try {
    return window.localStorage;
  } catch {
    return { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  }
}

export function PaneProvider({ systems, children }: { systems: readonly SystemManifest[]; children: ReactNode }): ReactNode {
  const defaultRoute = useMemo(
    () => systems.find((s) => s.id === "thread")?.routes[0]?.path ?? systems.find((s) => s.routes[0])?.routes[0]?.path ?? "/",
    [systems],
  );
  const systemsRef = useRef(systems);
  systemsRef.current = systems;
  const [layout, setLayout] = useState<Layout>(() => initialLayout(window.location.hash, hashStorage(), defaultRoute));
  const ref = useRef(layout);
  const lastHash = useRef<string>("");

  const commit = useCallback((next: Layout, mode: "push" | "replace" | "none") => {
    if (next === ref.current) return;
    ref.current = next;
    setLayout(next);
    saveLayout(hashStorage(), next);
    if (mode === "none") return;
    const h = formatLayout(next);
    if (h === lastHash.current) return;
    lastHash.current = h;
    if (mode === "push") window.history.pushState(MARK, "", h);
    else window.history.replaceState(MARK, "", h);
  }, []);

  // The first layout may come from storage or the default: show it in the address, in place.
  useEffect(() => {
    const h = formatLayout(ref.current);
    lastHash.current = h;
    saveLayout(hashStorage(), ref.current);
    if (window.location.hash !== h) window.history.replaceState(MARK, "", h);
    else if (window.history.state === null) window.history.replaceState(MARK, "", h);
  }, []);

  useEffect(() => {
    const sync = () => {
      const h = window.location.hash;
      if (h === lastHash.current) return;
      lastHash.current = h;
      const cur = ref.current;
      const raw = h.replace(/^#/, "");
      const traversal = window.history.state?.wolfpackLayout === true;
      if (raw.startsWith(MULTI_PREFIX) || traversal) {
        const p = parseLayout(h);
        if (p) commit(keepHistory(cur, p), "none");
        return;
      }
      const route = parseLayout(h)?.panes[0]?.route ?? defaultRoute;
      // A view or the pair gate wrote a plain hash. The pair page takes the whole screen; anything else navigates the focused pane.
      const path = route.split("?")[0];
      if (path === PAIR_PATH) commit(singlePane(route), "replace");
      else commit(navigateInPane(cur, cur.focus, route), "replace");
    };
    window.addEventListener("hashchange", sync);
    window.addEventListener("popstate", sync);
    return () => {
      window.removeEventListener("hashchange", sync);
      window.removeEventListener("popstate", sync);
    };
  }, [commit, defaultRoute]);

  const ctl = useMemo<PaneController>(() => {
    const cur = () => ref.current;
    const ratioOf = (route: string) => ratioForOpen(route, systemsRef.current, loadOverrides(), paneArea());
    return {
      navigate: (i, route) => commit(navigateInPane(cur(), i, route), "push"),
      openInOther: (i, route) => commit(openBeside(cur(), i, route, ratioOf), "push"),
      // ratioOf is the first pane's share with the route as second pane; on the left the new pane is first.
      openAt: (side, route) => commit(openAt(cur(), side, route, side === "right" ? ratioOf(route) : 1 - ratioOf(route)), "push"),
      link(i, route) {
        const from = cur().panes[i]?.route;
        if (from === undefined) return;
        if (linkMode(from, route, systemsRef.current) === "other") commit(openBeside(cur(), i, route, ratioOf), "push");
        else commit(navigateInPane(cur(), i, route), "push");
      },
      back: (i) => commit(backInPane(cur(), i), "replace"),
      close: (i) => commit(closePane(cur(), i), "push"),
      full: (i, on) => commit(setFull(cur(), on ? i : null), "push"),
      swap: () => commit(swapPanes(cur(), 0, 1), "push"),
      focus: (i) => commit(focusPane(cur(), i), "replace"),
      setRatio: (r) => commit(setRatio(cur(), r), "replace"),
    };
  }, [commit]);

  useEffect(() => {
    active = { ctl, focused: () => ref.current.focus };
    return () => {
      active = null;
    };
  }, [ctl]);

  const value = useMemo(() => ({ layout, ctl }), [layout, ctl]);
  return <LayoutContext.Provider value={value}>{children}</LayoutContext.Provider>;
}

/** The layout and its controller, for the host. Outside a provider: null. */
export function useLayoutOptional(): LayoutValue | null {
  return useContext(LayoutContext);
}

export function useLayout(): LayoutValue {
  const v = useContext(LayoutContext);
  if (!v) throw new Error("useLayout outside <PaneProvider>");
  return v;
}

/** The pane a subtree renders in; the host wraps each pane in it. */
export function PaneScope({ index, children }: { index: number; children: ReactNode }): ReactNode {
  return <PaneIndexContext.Provider value={index}>{children}</PaneIndexContext.Provider>;
}

export function usePaneIndex(): number | null {
  return useContext(PaneIndexContext);
}

export interface PaneApi {
  index: number;
  route: string;
  navigate(route: string): void;
  openInOther(route: string): void;
  back(): void;
  canBack: boolean;
  close(): void;
  full(on: boolean): void;
  swap(): void;
  isFull: boolean;
}

/** The pane this component renders in. Throws outside a pane. */
export function usePane(): PaneApi {
  const { layout, ctl } = useLayout();
  const index = usePaneIndex();
  if (index === null) throw new Error("usePane outside a pane");
  const p = layout.panes[index];
  return {
    index,
    route: p?.route ?? "/",
    navigate: (r) => ctl.navigate(index, r),
    openInOther: (r) => ctl.openInOther(index, r),
    back: () => ctl.back(index),
    canBack: (p?.history.length ?? 0) > 0,
    close: () => ctl.close(index),
    full: (on) => ctl.full(index, on),
    swap: () => ctl.swap(),
    isFull: layout.full === index,
  };
}

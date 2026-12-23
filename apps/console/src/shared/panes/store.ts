import { clampRatio, freshPane, MAX_PANES, singlePane, type Layout } from "./layout";
import { redirectRoute } from "../shell/hash-redirects";
import { parseLayout } from "./url";

/**
 * The last layout of this browser. Plain localStorage, not the hub prefs layer (PREF_KEYS): the layout is per browser by requirement,
 * and hub prefs follow the account across devices. Back stacks are dropped: only routes, ratio, full and focus persist.
 */
export const LAYOUT_KEY = "wolfpack.layout.v1";

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function saveLayout(store: Store, l: Layout): void {
  try {
    store.setItem(LAYOUT_KEY, JSON.stringify({ v: 1, routes: l.panes.map((p) => p.route), ratio: l.ratio, full: l.full, focus: l.focus }));
  } catch {
    /* storage full or blocked: the layout just does not persist */
  }
}

export function loadLayout(store: Store): Layout | null {
  try {
    const raw = store.getItem(LAYOUT_KEY);
    if (!raw) return null;
    const d = JSON.parse(raw) as { v?: unknown; routes?: unknown; ratio?: unknown; full?: unknown; focus?: unknown };
    if (d.v !== 1 || !Array.isArray(d.routes)) return null;
    const old = d.routes.filter((r): r is string => typeof r === "string" && r.startsWith("/")).map((r) => redirectRoute(r));
    if (old.length === 0) return null;
    // Old routes that now share one page merge into one pane; `at` maps an old pane index to its new one.
    const routes = old.filter((r, i) => old.indexOf(r) === i).slice(0, MAX_PANES);
    const at = old.map((r) => routes.indexOf(r)); // -1 for a pane cut by MAX_PANES
    const n = routes.length;
    const idx = (x: unknown) => (typeof x === "number" && Number.isInteger(x) && x >= 0 && x < old.length && at[x]! >= 0 ? at[x]! : null);
    return {
      v: 1,
      panes: routes.map((route) => freshPane(route)),
      ratio: clampRatio(typeof d.ratio === "number" ? d.ratio : 0.5),
      full: n === 1 ? 0 : idx(d.full),
      focus: idx(d.focus) ?? 0,
    };
  } catch {
    return null;
  }
}

export function resetLayout(store: Store): void {
  try {
    store.removeItem(LAYOUT_KEY);
  } catch {
    /* ignore */
  }
}

/** Precedence: a layout in the hash, then the stored one, then `defaultRoute` (chat) alone and full screen. */
export function initialLayout(hash: string, store: Store, defaultRoute: string): Layout {
  return parseLayout(hash) ?? loadLayout(store) ?? singlePane(redirectRoute(defaultRoute));
}

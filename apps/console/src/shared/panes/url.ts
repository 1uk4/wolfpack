import { redirectRoute, type HashRedirect } from "../shell/hash-redirects";
import { clampRatio, freshPane, MAX_PANES, singlePane, type Layout } from "./layout";

/**
 * Hash codec for a Layout (work-wolfpack-Ppv7QWl).
 *  - One pane: the plain route, `#/work?id=x` (a legacy hash decodes the same way).
 *  - Several panes: `#/~p=<route>~<route>&r=0.62&f=1&o=0`. System routes never start with "/~", so the prefix is unambiguous.
 *    Each route is percent-encoded with "~" also encoded, so "~", "&" and "=" inside a route cannot split anything.
 *    r = split ratio, f = full-screen pane (absent: none), o = focused pane.
 * Back stacks are not in the URL.
 */
export const MULTI_PREFIX = "/~";

function enc(route: string): string {
  return encodeURIComponent(route).replace(/~/g, "%7E");
}

export function formatLayout(l: Layout): string {
  const only = l.panes[0];
  if (l.panes.length === 1 && only) return `#${only.route}`;
  const parts = [`p=${l.panes.map((p) => enc(p.route)).join("~")}`, `r=${Number(l.ratio.toFixed(3))}`];
  if (l.full !== null) parts.push(`f=${l.full}`);
  parts.push(`o=${l.focus}`);
  return `#${MULTI_PREFIX}${parts.join("&")}`;
}

function index(v: string | undefined, n: number): number | null {
  if (v === undefined || !/^\d+$/.test(v)) return null;
  const i = Number(v);
  return i < n ? i : null;
}

/** Decodes a location hash. Null for an empty/root hash or a broken multi-pane hash (the caller falls back to the stored or default layout). */
export function parseLayout(hash: string, redirects?: readonly HashRedirect[]): Layout | null {
  const raw = hash.replace(/^#/, "");
  if (raw === "" || raw === "/") return null;
  if (!raw.startsWith(MULTI_PREFIX)) return singlePane(redirectRoute(raw.startsWith("/") ? raw : `/${raw}`, redirects));
  const params = new Map<string, string>();
  for (const kv of raw.slice(MULTI_PREFIX.length).split("&")) {
    const eq = kv.indexOf("=");
    if (eq > 0) params.set(kv.slice(0, eq), kv.slice(eq + 1));
  }
  const p = params.get("p");
  if (!p) return null;
  let routes: string[];
  try {
    routes = p.split("~").map((x) => decodeURIComponent(x));
  } catch {
    return null;
  }
  routes = routes
    .filter((r) => r.startsWith("/"))
    .slice(0, MAX_PANES)
    .map((r) => redirectRoute(r, redirects));
  if (routes.length === 0) return null;
  const n = routes.length;
  return {
    v: 1,
    panes: routes.map((route) => freshPane(route)),
    ratio: params.has("r") ? clampRatio(Number(params.get("r"))) : 0.5,
    full: n === 1 ? 0 : index(params.get("f"), n),
    focus: index(params.get("o"), n) ?? 0,
  };
}

/**
 * Old hash routes and where the nav regroup sends them (decision 0115, work-wolfpack-P3mYbAd). Pure, table driven.
 * Every row is active. A row's `active: false` switches it off (tests use it).
 */
import { oldLocationTarget } from "./old-paths";

export interface HashRedirect {
  /** Matches the path: "/memory" also matches "/memory/topic". */
  from: string;
  /** Exact match only (no sub-paths). */
  exact?: boolean;
  /** Only when the query matches (e.g. section=domains). */
  when?: (q: URLSearchParams) => boolean;
  /** The new path and query, without "#". `sub` is the rest of the old path after `from` ("keys" for "/pack/keys"), "" when none. */
  to: (q: URLSearchParams, sub: string) => string;
  active: boolean;
}

function address(path: string, entries: Iterable<[string, string]>): string {
  const qs = new URLSearchParams([...entries]).toString();
  return qs ? `${path}?${qs}` : path;
}
const carry = (q: URLSearchParams, drop: string[] = []): [string, string][] => [...q.entries()].filter(([k]) => !drop.includes(k));
const tabbed = (path: string, tab: string, q: URLSearchParams): string => address(path, [["tab", tab], ...carry(q, ["tab"])]);

/** Order matters: the first active row that matches wins, so specific rows come before general ones. */
export const HASH_REDIRECTS: readonly HashRedirect[] = [
  { from: "/graph", exact: true, to: (q) => address("/kb", carry(q)), active: true },
  { from: "/knowledge", exact: true, to: (q) => address("/kb", carry(q)), active: true },
  { from: "/memory", exact: true, to: (q) => tabbed("/kb", "memory", q), active: true },
  { from: "/activity", exact: true, to: (q) => tabbed("/kb", "activity", q), active: true },
  { from: "/pack/updates", exact: true, to: (q) => tabbed("/settings", "updates", q), active: true },
  { from: "/updates", exact: true, to: (q) => tabbed("/settings", "updates", q), active: true },
  {
    from: "/pack",
    when: (q) => q.get("section") === "domains",
    to: (q) => tabbed("/settings", "workspace", new URLSearchParams(carry(q, ["section"]))),
    active: true,
  },
  // Pack's own `tab` (the wolf page tab) is renamed `wolfTab`, since `tab` now picks the Settings tab. "/pack/<x>" has no route of its own (only /pack/updates, above): <x> names the Pack section.
  {
    from: "/pack",
    to: (q, sub) =>
      address("/settings", [
        ["tab", "pack"],
        ...(sub ? [["section", sub.split("/")[0]!] as [string, string]] : []),
        ...carry(q, sub ? ["section"] : []).map(([k, v]): [string, string] => [k === "tab" ? "wolfTab" : k, v]),
      ]),
    active: true,
  },
  { from: "/usage", exact: true, to: (q) => tabbed("/settings", "usage", q), active: true },
  // The Approvals tab became the Needs you page (work-wolfpack-lXvaZu4). An address that names an item leads to that item in Work.
  {
    from: "/work",
    exact: true,
    when: (q) => q.get("tab") === "approvals",
    to: (q) => {
      const id = q.get("id") || q.get("item");
      return id ? address("/work", [["id", id], ...carry(q, ["tab", "id", "item"])]) : address("/needs-you", carry(q, ["tab"]));
    },
    active: true,
  },
];

function split(hash: string): { path: string; query: URLSearchParams } {
  const raw = hash.replace(/^#/, "");
  const cut = raw.indexOf("?");
  const p = (cut < 0 ? raw : raw.slice(0, cut)).replace(/\/+$/, "");
  return { path: p.startsWith("/") ? p : `/${p}`, query: new URLSearchParams(cut < 0 ? "" : raw.slice(cut + 1)) };
}

/** The new hash ("#/kb?tab=memory") for an old one, or null when no active row matches. One step: a target never matches a row. */
export function redirectHash(hash: string, table: readonly HashRedirect[] = HASH_REDIRECTS): string | null {
  const { path, query } = split(hash);
  for (const r of table) {
    if (!r.active) continue;
    const hit = path === r.from || (!r.exact && path.startsWith(`${r.from}/`));
    if (hit && (!r.when || r.when(query))) return `#${r.to(query, path.slice(r.from.length).replace(/^\//, ""))}`;
  }
  return null;
}

/**
 * The address the page should show on load, or null to leave it: an old console path ("/work/a", "/?pack=keys") becomes its hash address,
 * and a moved hash ("#/graph") is rewritten. Both at once ("/memory") give the final one. Multi-pane hashes are redirected pane by pane in parseLayout.
 */
export function redirectLocation(pathname: string, search: string, hash: string): string | null {
  const old = oldLocationTarget(pathname, search, hash);
  const full = old ?? `${pathname}${search}${hash}`;
  const at = full.indexOf("#");
  const moved = at >= 0 ? redirectHash(full.slice(at)) : null;
  return moved !== null ? `${full.slice(0, at)}${moved}` : old;
}

/** Same for a pane route ("/memory?x=1", no "#"). Returns the route unchanged when nothing matches. */
export function redirectRoute(route: string, table: readonly HashRedirect[] = HASH_REDIRECTS): string {
  const to = redirectHash(route, table);
  return to === null ? route : to.slice(1);
}

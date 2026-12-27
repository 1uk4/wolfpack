/**
 * The old console's addresses (apps/console/app/**, proxy.ts packRedirect, next.config activityRedirects) and where each goes now
 * (work-wolfpack-VM6IwVF). Dynamic pages become query routes. Pure: `oldLocationTarget` takes the browser's pathname, search and hash
 * and returns the new location, or null when it is already right. The old console keeps its own copies until F18.
 * The old pages are deleted (work-wolfpack-Ys7efDY); the rows stay so old bookmarks still land.
 */

/** The Pack sections of the old console (src/core/pack/pack-sections.ts), copied because shared/ imports nothing else. */
const PACK_SECTIONS = ["machines", "devices", "wolves", "domains", "keys", "this-device"] as const;
const WOLF_TABS = ["appearance", "models", "behaviour", "access", "yaml", "prompts"] as const;
const DEFAULT_WOLF_TAB = "models";
/** Query params of the old Pack redirect that are rebuilt rather than carried over. */
const PACK_PARAMS = ["pack", "wolf", "wolfTab", "view"];

type Params = Record<string, string>;

export interface OldPage {
  /** An app/ route in Next syntax: "/work/[id]", "/pack/wolves/[...rest]". Redirect sources outside app/ use plain paths. */
  pattern: string;
  /** The new hash path and query, without "#". `q` is the old query. */
  to: (params: Params, q: URLSearchParams) => string;
}

const dec = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

function address(path: string, entries: Iterable<[string, string]>): string {
  const qs = new URLSearchParams([...entries]).toString();
  return qs ? `${path}?${qs}` : path;
}
const carry = (q: URLSearchParams, drop: string[] = []): [string, string][] => [...q.entries()].filter(([k]) => !drop.includes(k));

const asTab = (raw: string | null | undefined): string => {
  if (raw === "overview") return DEFAULT_WOLF_TAB;
  return WOLF_TABS.find((t) => t === raw) ?? DEFAULT_WOLF_TAB;
};

/** /pack?section=<s>[&wolf=host/name][&wolfTab=<t>]: a wolf's page is a query too. Old ?wolf=&wolfTab= and ?view=prompt:<id> are honoured. */
function packTarget(section: string, wolf: { host: string; name: string; tab?: string } | null, q: URLSearchParams): string {
  const known = PACK_SECTIONS.find((s) => s === section) ?? "machines";
  const out: [string, string][] = [["section", known]];
  if (known === "wolves") {
    let host = wolf?.host;
    let name = wolf?.name;
    const legacy = q.get("wolf") ?? "";
    const cut = legacy.indexOf("/");
    if (!wolf && cut > 0 && cut < legacy.length - 1) {
      host = legacy.slice(0, cut);
      name = legacy.slice(cut + 1);
    }
    if (host && name) {
      out.push(["wolf", `${host}/${name}`]);
      const prompt = (q.get("view") ?? "").startsWith("prompt:");
      const tab = prompt ? "prompts" : asTab(wolf?.tab ?? q.get("wolfTab"));
      if (tab !== DEFAULT_WOLF_TAB) out.push(["wolfTab", tab]);
    }
  }
  return address("/pack", [...out, ...carry(q, ["pack", "wolf", "wolfTab"])]);
}

const sectionPage = (p: Params, q: URLSearchParams): string =>
  p.section === "updates" ? address("/pack/updates", carry(q)) : packTarget(p.section ?? "", null, q);

export const OLD_PAGES: readonly OldPage[] = [
  { pattern: "/", to: (_p, q) => address("/", carry(q)) },
  { pattern: "/chat/new", to: () => "/threads" },
  { pattern: "/graph", to: (_p, q) => address("/graph", carry(q)) },
  { pattern: "/pipeline", to: () => "/graph" },
  // F11's Activity history page (?target=, ?kind= filters ride along).
  { pattern: "/activity", to: (_p, q) => address("/activity", carry(q)) },
  // next.config activityRedirects: the old KB Activity page opens the graph's Activity panel on the KB tab (a domain rides along).
  { pattern: "/kb-activity", to: (_p, q) => address("/graph", [["activity", "kb"], ...carry(q, ["activity"])]) },
  { pattern: "/settings", to: (_p, q) => packTarget("wolves", null, q) },
  { pattern: "/prompts", to: (_p, q) => packTarget("wolves", null, q) },
  { pattern: "/pair", to: (_p, q) => address("/pair", carry(q)) },
  { pattern: "/workspace", to: () => "/pack?section=domains" },
  { pattern: "/pack", to: (_p, q) => packTarget("machines", null, q) },
  { pattern: "/pack/[section]", to: sectionPage },
  {
    pattern: "/pack/wolves/[...rest]",
    to: (p, q) => {
      const [host, name, tab] = (p.rest ?? "").split("/").filter(Boolean).map(dec);
      return packTarget("wolves", host && name ? { host, name, tab } : null, q);
    },
  },
  { pattern: "/work", to: (_p, q) => address("/work", carry(q)) },
  { pattern: "/work/[id]", to: (p, q) => address("/work", [["id", p.id ?? ""], ...carry(q, ["id"])]) },
  { pattern: "/kb/work/[id]", to: (p, q) => address("/work", [["id", p.id ?? ""], ...carry(q, ["id"])]) },
  { pattern: "/kb/entry/[id]", to: (p, q) => address("/kb/entry", [["id", p.id ?? ""], ...carry(q, ["id"])]) },
  { pattern: "/wolf/[name]", to: (p, q) => address("/threads", [["wolf", p.name ?? ""], ...carry(q, ["wolf"])]) },
  {
    pattern: "/wolf/[name]/thread/[threadId]",
    to: (p, q) => address("/threads", [["wolf", p.name ?? ""], ["id", p.threadId ?? ""], ...carry(q, ["wolf", "id"])]),
  },
  {
    pattern: "/wolf/[name]/memory/topic/[id]",
    to: (p, q) => address("/memory/topic", [["wolf", p.name ?? ""], ["id", p.id ?? ""], ...carry(q, ["wolf", "id"])]),
  },
];

function matchPattern(pattern: string, pathname: string): Params | null {
  const pat = pattern.split("/").filter(Boolean);
  const seg = pathname.split("/").filter(Boolean);
  const params: Params = {};
  for (let i = 0; i < pat.length; i++) {
    const p = pat[i]!;
    const rest = /^\[\.\.\.(\w+)\]$/.exec(p);
    if (rest) {
      if (seg.length <= i) return null;
      params[rest[1]!] = seg.slice(i).join("/");
      return params;
    }
    const one = /^\[(\w+)\]$/.exec(p);
    if (one) {
      if (seg[i] === undefined) return null;
      params[one[1]!] = dec(seg[i]!);
    } else if (seg[i] !== p) return null;
  }
  return seg.length === pat.length ? params : null;
}

/** Not an app page: the API, framework paths, and files with an extension (index.html, the service worker, icons). */
function isShellPath(pathname: string): boolean {
  if (pathname.startsWith("/api/") || pathname.startsWith("/_next/") || pathname.startsWith("/v1/")) return false;
  return !/\.[A-Za-z0-9]+$/.test(pathname);
}

/** The new hash path and query ("/work?id=a") for an old pathname and search. An unknown path keeps its address, which shows not-found. */
export function oldAddress(pathname: string, search: string): string {
  const path = pathname.replace(/\/+$/, "") || "/";
  const q = new URLSearchParams(search);
  for (const page of OLD_PAGES) {
    const params = matchPattern(page.pattern, path);
    if (params) return page.to(params, q);
  }
  return address(path, carry(q));
}

/**
 * Where a browser location should move to on load, or null. `/work/a` becomes `/#/work?id=a`; a page URL with `?pack=<section>` becomes the
 * Pack address carrying the origin page in `from` (as proxy.ts packRedirect did). The bare root stays.
 */
export function oldLocationTarget(pathname: string, search: string, hash: string): string | null {
  if (!isShellPath(pathname)) return null;
  const path = pathname.replace(/\/+$/, "") || "/";
  const q = new URLSearchParams(search);
  const isPack = path === "/pack" || path.startsWith("/pack/");
  if (q.has("pack") && !isPack && path !== "/pair") {
    const keep = new URLSearchParams(carry(q).filter(([k]) => k === "wolf" || k === "wolfTab" || k === "view"));
    const base = packTarget(q.get("pack") ?? "", null, keep);
    const from = oldAddress(path, new URLSearchParams(carry(q, PACK_PARAMS)).toString());
    return `/#${base}${base.includes("?") ? "&" : "?"}${new URLSearchParams({ from }).toString()}`;
  }
  if (path === "/" && search === "") return null;
  // A query on the root of a page that already has a hash route ("/?code=c#/pair") moves into that route's query; the route stays.
  if (path === "/" && hash.startsWith("#/")) {
    const cut = hash.indexOf("?");
    const route = cut < 0 ? hash.slice(1) : hash.slice(1, cut);
    const merged = new URLSearchParams(cut < 0 ? "" : hash.slice(cut + 1));
    for (const [k, v] of q) merged.append(k, v);
    const qs = merged.toString();
    return `/#${route}${qs ? `?${qs}` : ""}`;
  }
  const target = oldAddress(path, search);
  // The pairing link carries its token in the old hash ("/pair#token=…"): it rides along as query.
  if (path === "/pair" && hash.length > 1) return `/#${target}${target.includes("?") ? "&" : "?"}${hash.slice(1)}`;
  return `/#${target}`;
}

/**
 * GET /v1/kb/activity: the hub's own ledger, contributions lane and curator state. No relay to a wolf.
 *
 * Query: `since` (7d|30d|all|ISO, default 30d), `before` (cursor), `limit` (1..200, default 50; larger values are clamped to 200),
 * `domain`. `domain` restricts `changes` and the decision feed to one domain (`(unplaced)` selects entries whose domain cannot be
 * resolved). A decision belongs to its entry's domain, else to its contribution's domain hint when that is a real
 * domain; with `domain` set, decisions with neither are excluded from the feed and its counts. `since` applies to decisions AND changes.
 *
 * Caches (two, independent):
 *  - ledger index (events -> ActivityIndex) keyed on the ledger file's (mtimeMs, size); rebuilt only when the ledger changes.
 *  - entry-id -> domain map (a directory listing, no file is opened) with a short TTL (ENTRY_SCAN_TTL_MS), so a sweep that appends
 *    to the ledger never triggers a full entry scan, and entries moved without a ledger append show up within the TTL.
 *    Titles are read per request, only for the (at most 10 per domain) change items returned, so a title edit shows immediately.
 * The lane is read fresh every time (bounded directory listings, see readIncoming). A missing ledger is the empty index.
 */
import { createTextFilePort, type TextFilePort } from "../../ports/text-file.js";
import { join, resolve } from "node:path";
import {
  oneLine,
  buildActivityIndex,
  buildActivityIndexAsync,
  type ActivityPage,
  type ActivityQuery,
  type Incoming,
  entryTitleFromMarkdown,
  fsEntryResolver,
  listDomains,
  pageActivity,
  readIncoming,
  readSweepCurrent,
  readLedger,
  readLedgerAsync,
  scanEntryDomains,
  UNPLACED,
  type ActivityIndex,
  type EntryResolver,
} from "@wolfpack/kb-curate/librarian";
import { ledgerFile, type KbRoots } from "@wolfpack/kb-store/shared";
import { readSections, readSectionIndex } from "@wolfpack/kb-store/store";
import type { KbActivityResponse } from "@wolfpack/protocol";
import type { Curator } from "../curator/curator.js";
import { resolveEntrySection, resolveEntrySectionAsync, loadSectionTree } from "@wolfpack/kb-read/entry-section";
import { HubError } from "../../server/errors.js";
import { createSyncFilePort, type SyncFilePort } from "../../ports/sync-files.js";
import { CONTRIBUTIONS_LANE } from "../../ports/layout.js";

/** A curator error for display: first line, absolute paths reduced to their basename (or <path>), secrets redacted, capped. */
export function safeError(e: string): string {
  const line = e.split("\n").find((l) => l.trim() !== "") ?? "";
  const paths = line.replace(/(?:[A-Za-z]:)?(?:[\\/][^\s'"`:,;()<>\\/]+){2,}[\\/]?/g, (m) => {
    const base = m.split(/[\\/]/).filter(Boolean).pop();
    return base && base.length <= 60 ? base : "<path>";
  });
  return oneLine(paths, 240);
}

/** Section chains for one request: the section tree and entry index are read once, on the first lookup; only an entry no tree lists falls back to the per-entry file lookup. */
const withSections = (r: EntryResolver, roots: KbRoots): EntryResolver => {
  let tree: { byId: Map<string, { id: unknown; title?: unknown; parent?: unknown }>; index: Map<string, string> } | undefined;
  const load = () => {
    if (tree) return tree;
    try {
      tree = { byId: new Map(readSections(roots).map((x) => [String(x.id), x])), index: readSectionIndex(roots) };
    } catch {
      tree = { byId: new Map(), index: new Map() };
    }
    return tree;
  };
  return {
    ...r,
    sections: (id) => {
      const { byId, index } = load();
      const sec = index.get(id);
      if (!sec) return resolveEntrySection(roots, id)?.chain;
      const chain: Array<{ id: string; title: string }> = [];
      for (
        let cur = byId.get(sec);
        cur && chain.length < 12 && !chain.some((c) => c.id === String(cur!.id));
        cur = cur.parent ? byId.get(String(cur.parent)) : undefined
      )
        chain.unshift({ id: String(cur.id), title: typeof cur.title === "string" && cur.title ? cur.title : String(cur.id) });
      return chain.length ? chain : undefined;
    },
  };
};

const ENTRY_SCAN_TTL_MS = 5_000;
const TITLE_CACHE_MAX = 5_000;
/** The incoming lane is re-read at most this often (one shared in-flight read); its ages are therefore up to this stale. */
const INCOMING_TTL_MS = 3_000;

interface KbActivityQuery {
  since?: string | null;
  before?: string | null;
  limit?: string | null;
  domain?: string | null;
}

export interface KbActivity {
  /** TEST-ONLY: synchronous (blocks the event loop on a large ledger). Production routes use readAsync. */
  read(query: KbActivityQuery): KbActivityResponse;
  /** Same answer without blocking the event loop: async ledger (incremental) / listing / title reads, one shared in-flight build per ledger signature. */
  readAsync(query: KbActivityQuery): Promise<KbActivityResponse>;
}

const DAY = 86_400_000;
const ISO_RE = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;

export function createKbActivity(
  d: { roots: KbRoots; inboxRoot: string; receiptsRoot: string; curator?: Curator; now?: () => number },
  deps: { ledgerStat?: SyncFilePort; files?: TextFilePort } = {},
): KbActivity {
  const ledgerStat = deps.ledgerStat ?? createSyncFilePort();
  const files = deps.files ?? createTextFilePort();
  const now = d.now ?? Date.now;
  let cached: { sig: string; index: ActivityIndex; m: number } | undefined;
  let domains: { at: number; map: Map<string, string> } | undefined;
  const lane: "hub" | "custom" = resolve(d.inboxRoot) === resolve(d.roots.opsRoot, CONTRIBUTIONS_LANE) ? "hub" : "custom";

  const index = (): ActivityIndex => {
    let sig = "none";
    const s = ledgerStat.stat(ledgerFile(d.roots)); // no ledger yet: "none"
    if (s) sig = `${s.mtimeMs}:${s.size}`;
    if (cached?.sig === sig) return cached.index;
    const built = buildActivityIndex(sig === "none" ? [] : readLedger(d.roots));
    cached = { sig, index: built, m: s?.mtimeMs ?? 0 };
    return built;
  };

  const entryDomains = (t: number): Map<string, string> => {
    if (!domains || t - domains.at >= ENTRY_SCAN_TTL_MS || t < domains.at) domains = { at: t, map: scanEntryDomains(d.roots.kbBase) };
    return domains.map;
  };

  const titleCache = new Map<string, { mtimeMs: number; title: string | undefined }>();
  let indexInflight: { sig: string; p: Promise<ActivityIndex> } | undefined;
  let domainsInflight: Promise<Map<string, string>> | undefined;

  const indexAsync = async (): Promise<ActivityIndex> => {
    const st = await files.stat(ledgerFile(d.roots)).catch(() => undefined);
    const sig = st ? `${st.mtimeMs}:${st.size}` : "none";
    if (cached?.sig === sig) return cached.index;
    if (indexInflight?.sig === sig) return indexInflight.p; // duplicate or re-issued request: share the build
    const p = (async () => {
      const events = sig === "none" ? [] : await readLedgerAsync(d.roots); // appends only parse the new bytes
      const built = await buildActivityIndexAsync(events); // chunked fold, yields every FOLD_CHUNK events
      if (!cached || (st?.mtimeMs ?? 0) >= cached.m) cached = { sig, index: built, m: st?.mtimeMs ?? 0 }; // an older build never replaces a newer cached sig
      return built;
    })();
    indexInflight = { sig, p };
    void p.then(
      () => {
        if (indexInflight?.p === p) indexInflight = undefined;
      },
      () => {
        if (indexInflight?.p === p) indexInflight = undefined;
      },
    );
    return p;
  };

  const entryDomainsAsync = async (t: number): Promise<Map<string, string>> => {
    if (domains && t - domains.at < ENTRY_SCAN_TTL_MS && t >= domains.at) return domains.map;
    domainsInflight ??= (async () => {
      const map = new Map<string, string>();
      for (const dom of listDomains(d.roots.kbBase)) {
        const names = await files.list(join(d.roots.kbBase, "domains", dom, "entries"));
        for (const f of names) if (f.endsWith(".md")) map.set(f.slice(0, -3), dom);
        await new Promise<void>((r) => setImmediate(r));
      }
      domains = { at: t, map };
      return map;
    })().finally(() => {
      domainsInflight = undefined;
    });
    return domainsInflight;
  };

  /** Titles cached per entry file + mtime; one async stat per asked id, a read only when the file changed. */
  const loadTitles = async (ids: Iterable<string>, emap: Map<string, string>): Promise<void> => {
    await Promise.all(
      [...ids].map(async (id) => {
        const dom = emap.get(id);
        if (!dom) return;
        const file = join(d.roots.kbBase, "domains", dom, "entries", `${id}.md`);
        try {
          const m = (await files.stat(file)).mtimeMs;
          const hit = titleCache.get(file);
          if (hit?.mtimeMs === m) {
            titleCache.delete(file);
            titleCache.set(file, hit);
            return;
          }
          titleCache.delete(file); // re-insert last: Map order is the LRU order
          titleCache.set(file, {
            mtimeMs: m,
            title: entryTitleFromMarkdown(
              (await files.read(file)) ??
                (() => {
                  throw new Error("gone");
                })(),
            ),
          });
          while (titleCache.size > TITLE_CACHE_MAX) titleCache.delete(titleCache.keys().next().value!);
        } catch {
          titleCache.delete(file);
        }
      }),
    );
  };
  const cachedTitle = (id: string, emap: Map<string, string>): string | undefined => {
    const dom = emap.get(id);
    return dom ? titleCache.get(join(d.roots.kbBase, "domains", dom, "entries", `${id}.md`))?.title : undefined;
  };

  const parse = (q: KbActivityQuery, t: number): ActivityQuery => {
    let sinceMs: number | undefined;
    const since = q.since ?? "30d";
    if (since === "all") sinceMs = undefined;
    else if (since === "7d" || since === "30d") sinceMs = t - (since === "7d" ? 7 : 30) * DAY;
    else {
      const p = ISO_RE.test(since) ? Date.parse(since) : NaN;
      if (!Number.isFinite(p)) throw new HubError("invalid_request", "since must be 7d, 30d, all or an ISO timestamp");
      sinceMs = p;
    }
    let limit = 50;
    if (q.limit != null) {
      if (!/^\d{1,6}$/.test(q.limit) || Number(q.limit) < 1)
        throw new HubError("invalid_request", "limit must be an integer >= 1 (values above 200 are clamped to 200)");
      limit = Math.min(200, Number(q.limit));
    }
    if (q.before != null && !/^[^|]{1,64}\|[^|]{1,128}$/.test(q.before)) throw new HubError("invalid_request", "before is not a cursor from nextCursor");
    const domain = q.domain ? q.domain : undefined;
    if (domain !== undefined && domain !== UNPLACED && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(domain))
      throw new HubError("invalid_request", "malformed domain");

    return { sinceMs, ...(q.before != null ? { before: q.before } : {}), limit, ...(domain ? { domain } : {}) };
  };

  const compose = (
    t: number,
    emap: Map<string, string>,
    page: ActivityPage,
    incomingOf: (known: ReadonlySet<string>) => Incoming,
    dirDomains: readonly string[],
  ): KbActivityResponse => {
    const knownDomains = new Set([...dirDomains, ...emap.values()]);
    const { waitingByDomain, bad, ...lane_ } = incomingOf(knownDomains);
    const incoming = { ...lane_, bad: bad.map((b) => ({ ...b, reason: safeError(b.reason) })) };
    const entryCount = new Map<string, number>();
    for (const dom of emap.values()) entryCount.set(dom, (entryCount.get(dom) ?? 0) + 1);
    const act = new Map(page.domains.map((x) => [x.domain, x]));
    const names = new Set([...dirDomains, ...entryCount.keys()]);
    const domainSummaries = [...names].sort().map((name) => {
      const a = act.get(name);
      return {
        domain: name,
        entries: entryCount.get(name) ?? 0,
        waiting: waitingByDomain.get(name) ?? 0,
        ...(a?.lastChangeAt ? { lastChangeAt: a.lastChangeAt } : {}),
        contributors: a?.contributors ?? [],
        decided: a?.decided ?? 0,
        recent: a?.recent ?? [],
      };
    });
    const st = d.curator?.status();
    const on = st?.enabled === true;
    const badBy = new Map<string, number>();
    for (const w of incoming.wolves) if (w.bad) badBy.set(w.wolf, w.bad);
    const attWolves = new Set([...page.attention.map((a) => a.wolf), ...badBy.keys()]);
    const attention = [...attWolves].sort().map((wolf) => {
      const a = page.attention.find((x) => x.wolf === wolf);
      return { wolf, reject: a?.reject ?? 0, parked: a?.parked ?? 0, unclassified: a?.unclassified ?? 0, bad: badBy.get(wolf) ?? 0, items: a?.items ?? [] };
    });
    const current = on && st?.running ? readSweepCurrent(d.roots.denLocal) : undefined;
    return {
      generatedAt: new Date(t).toISOString(),
      source: { lane, hasDecisions: page.hasDecisions, curator: on ? "on" : "off" },
      incoming,
      domains: domainSummaries,
      attention,
      decisions: page.decisions,
      changes: page.changes,
      ...(on && st
        ? {
            sweep: {
              running: st.running,
              ...(st.stuckSince ? { stuckSince: st.stuckSince } : {}),
              ...(st.running && current ? { current } : {}),
              ...(st.last ? { last: { ...st.last, ...(st.last.error ? { error: safeError(st.last.error) } : {}) } } : {}),
            },
          }
        : {}),
    } as KbActivityResponse;
  };

  let incCache: { at: number; value: Incoming } | undefined;
  let incInflight: Promise<Incoming> | undefined;
  /** The lane listing is sync (bounded stats, head reads cached by mtime): cache it INCOMING_TTL_MS and share one read, run after a yield. */
  const incomingAsync = async (t: number, known: ReadonlySet<string>): Promise<Incoming> => {
    if (incCache && t - incCache.at < INCOMING_TTL_MS && t >= incCache.at) return incCache.value;
    incInflight ??= (async () => {
      await new Promise<void>((r) => setImmediate(r));
      const value = readIncoming(d.inboxRoot, t, known);
      incCache = { at: t, value };
      return value;
    })().finally(() => {
      incInflight = undefined;
    });
    return incInflight;
  };

  return {
    read(q) {
      const t = now();
      const emap = entryDomains(t);
      const page = pageActivity(index(), parse(q, t), withSections(fsEntryResolver(d.roots.kbBase, emap), d.roots));
      return compose(t, emap, page, (known) => readIncoming(d.inboxRoot, t, known), listDomains(d.roots.kbBase));
    },
    async readAsync(q) {
      const t = now();
      const pq = parse(q, t); // validates once
      const [idx, emap] = await Promise.all([indexAsync(), entryDomainsAsync(t)]);
      const dirDomains = listDomains(d.roots.kbBase); // once per request
      const known = new Set([...dirDomains, ...emap.values()]);
      const asked = new Set<string>();
      // Pass 1 (pure, in memory, bounded by the page limit): which ids does this page show? Everything else below runs once per request.
      pageActivity(idx, pq, {
        domain: (id) => emap.get(id),
        title: (id) => {
          asked.add(id);
          return cachedTitle(id, emap);
        },
        known: () => known,
      });
      await loadTitles(asked, emap);
      const tree = loadSectionTree(d.roots); // snapshot read once per request (mtime-cached)
      const chains = new Map<string, Array<{ id: string; title: string }> | undefined>();
      await Promise.all(
        [...asked].map(async (id) => {
          const dom = emap.get(id);
          if (dom) chains.set(id, (await resolveEntrySectionAsync(d.roots, id, dom, tree))?.chain);
        }),
      );
      const page = pageActivity(idx, pq, {
        domain: (id) => emap.get(id),
        title: (id) => cachedTitle(id, emap),
        known: () => known,
        sections: (id) => chains.get(id),
      });
      const incoming = await incomingAsync(t, known);
      const out = compose(t, emap, page, () => incoming, dirDomains);
      return { ...out, source: { ...out.source, activityAsync: true } };
    },
  };
}

/**
 * GET /v1/kb/usage/:domain: per-entry KB read counters joined with ledger dates, work graduation dates and a 30-day read count, plus section sums at read time.
 * Counters come from kb-usage (totals, first/last, hits, wolves, kinds, sparse per-day reads). Ledger dates come from the hub ledger via
 * readLedgerAsync (incremental, cached per process) folded incrementally into a per-entry index cached per ledger root.
 *  created = earliest entry_written `create`; promoted = latest entry_written. Every entry_written action (create, merge, supersede) is a promotion
 *  of a contribution into the KB, so promoted is the latest of all three.
 *  graduated = join: the sweep writes a ledger `decision` event {denTopicId, outcome create|merge, entryId} per contribution; a graduation's den topic id is
 *  `work-<domain>-<id>` (or `~<slug>` for splits), so workIdOfTopic gives the work item and its folded `graduated` date (work-state cache) is the date.
 *  With several graduated items touching one entry the earliest wins. No new ledger event. Entries touched only by non-work contributions stay null.
 * Entries come from the domain's entry files (membershipOf), so never-read entries appear with zeros; unplaced entries (sectionId null) are in no section sum.
 * Section sums: `entries`/`reads`/`reads30d`/`hits`/`neverRead` include descendant sections; `lastRead`/`lastPromoted`/`lastGraduated` are the max over the subtree.
 */
import { membershipOf, readLedgerAsync, readSectionsShared } from "@wolfpack/kb-curate/librarian";
import { workIdOfTopic } from "@wolfpack/work";
import { readEntryCached } from "@wolfpack/kb-store/store";
import { entriesDir } from "@wolfpack/kb-store/shared";
import { join } from "node:path";
import type { KbEvent } from "@wolfpack/kb-store/shared";
import type { KbRoots } from "@wolfpack/kb-store/shared";
import { DAY_MS, WINDOW_DAYS } from "@wolfpack/kb-read";
import type { KbUsage } from "./kb-usage.js";
import { cachedWorkState } from "../work/work-state.js";

interface KbUsageEntry {
  id: string;
  title: string;
  sectionId: string | null;
  reads: number;
  reads30d: number;
  hits: number;
  first: number | null;
  last: number | null;
  lastHit: number | null;
  wolves: Record<string, number>;
  kinds: Record<string, number>;
  created: string | null;
  promoted: string | null;
  graduated: string | null;
  graduatedFrom: string | null;
}
interface KbUsageSection {
  id: string;
  title: string;
  parentId: string | null;
  entries: number;
  reads: number;
  reads30d: number;
  hits: number;
  neverRead: number;
  neverReadShare: number;
  lastRead: number | null;
  lastPromoted: string | null;
  lastGraduated: string | null;
}
export interface KbUsageReport {
  domain: string;
  map: number;
  search: number;
  entries: KbUsageEntry[];
  sections: KbUsageSection[];
}

interface Dates {
  created?: string;
  promoted?: string;
  works?: Set<string>;
}
interface Folded {
  events: readonly KbEvent[];
  n: number;
  dates: Map<string, Dates>;
}
const folds = new Map<string, Folded>();
/** Fold only the events past the last seen index while the array is the same object; a new array (ledger reread) refolds. Cached per ledger root. */
function datesOf(key: string, events: readonly KbEvent[]): Map<string, Dates> {
  let f = folds.get(key);
  if (!f || f.events !== events || f.n > events.length) {
    f = { events, n: 0, dates: new Map() };
    if (folds.size > 16) folds.clear();
    folds.set(key, f);
  }
  for (let i = f.n; i < events.length; i++) {
    const e = events[i]!;
    if (e.t === "entry_written") {
      const d = f.dates.get(e.entryId) ?? {};
      if (e.action === "create" && (!d.created || e.at < d.created)) d.created = e.at;
      if (!d.promoted || e.at > d.promoted) d.promoted = e.at;
      f.dates.set(e.entryId, d);
    } else if (e.t === "decision" && e.entryId && (e.outcome === "create" || e.outcome === "merge")) {
      const w = workIdOfTopic(e.denTopicId);
      if (!w) continue;
      const d = f.dates.get(e.entryId) ?? {};
      (d.works ??= new Set()).add(w);
      f.dates.set(e.entryId, d);
    }
  }
  f.n = events.length;
  return f.dates;
}

export async function kbUsageReport(roots: KbRoots, usage: KbUsage, domain: string, now = Date.now()): Promise<KbUsageReport> {
  const dates = datesOf(roots.kbBase, await readLedgerAsync(roots));
  const work = cachedWorkState(roots);
  const cutoff = Math.floor(now / DAY_MS) - (WINDOW_DAYS - 1);
  const u = usage.getKbUsage(domain);
  const { map, unplaced } = membershipOf(roots, domain);
  const ids = [...map.keys(), ...unplaced].sort();
  const entries: KbUsageEntry[] = ids.map((id) => {
    const c = u.entries[id],
      d = dates.get(id);
    let reads30d = 0;
    for (const [k, n] of Object.entries(c?.days ?? {})) if (Number(k) >= cutoff) reads30d += n;
    let graduated: string | null = null,
      graduatedFrom: string | null = null;
    for (const w of d?.works ?? []) {
      const g = work.get(w as never)?.graduated;
      if (g && (graduated === null || g < graduated)) {
        graduated = String(g);
        graduatedFrom = w;
      }
    }
    let title = id;
    try {
      const t = readEntryCached(join(entriesDir(roots, domain), `${id}.md`))?.fields.title;
      if (t) title = String(t);
    } catch {
      /* keep the id */
    }
    return {
      id,
      title,
      sectionId: map.get(id) ?? null,
      reads: c?.reads ?? 0,
      reads30d,
      hits: c?.hits ?? 0,
      first: c && c.reads > 0 ? c.first : null,
      last: c && c.reads > 0 ? c.last : null,
      lastHit: c?.lastHit ?? null,
      wolves: c?.wolves ?? {},
      kinds: c?.kinds ?? {},
      created: d?.created ?? null,
      promoted: d?.promoted ?? null,
      graduated,
      graduatedFrom,
    };
  });
  // The domain's tree: every section on a path from a root down to a member section (parents may carry no domain), plus empty sections of this domain.
  const all = new Map<string, { id: unknown; title?: unknown; parent?: unknown; domain?: unknown }>();
  for (const s of readSectionsShared(roots)) all.set(String(s.id), s as never);
  const memberSecs = new Set(map.values());
  const keep = new Set<string>();
  for (const id of memberSecs)
    for (let cur: string | null = id; cur && all.has(cur) && !keep.has(cur);) {
      keep.add(cur);
      const p: unknown = all.get(cur)!.parent;
      cur = p ? String(p) : null;
    }
  for (const [id, s] of all) if (s.domain === domain) keep.add(id);
  const own = new Map<string, KbUsageSection>();
  for (const id of keep) {
    const s = all.get(id)!;
    own.set(id, {
      id,
      title: String(s.title ?? id),
      parentId: s.parent ? String(s.parent) : null,
      entries: 0,
      reads: 0,
      reads30d: 0,
      hits: 0,
      neverRead: 0,
      neverReadShare: 0,
      lastRead: null,
      lastPromoted: null,
      lastGraduated: null,
    });
  }
  const add = (sec: KbUsageSection, e: KbUsageEntry): void => {
    sec.entries++;
    sec.reads += e.reads;
    sec.reads30d += e.reads30d;
    sec.hits += e.hits;
    if (e.reads === 0) sec.neverRead++;
    if (e.last !== null && (sec.lastRead === null || e.last > sec.lastRead)) sec.lastRead = e.last;
    if (e.promoted && (sec.lastPromoted === null || e.promoted > sec.lastPromoted)) sec.lastPromoted = e.promoted;
    if (e.graduated && (sec.lastGraduated === null || e.graduated > sec.lastGraduated)) sec.lastGraduated = e.graduated;
  };
  for (const e of entries) {
    const seen = new Set<string>();
    for (let id = e.sectionId; id && own.has(id) && !seen.has(id); id = own.get(id)!.parentId) {
      seen.add(id);
      add(own.get(id)!, e);
    }
  }
  const sections = [...own.values()];
  for (const s of sections) s.neverReadShare = s.entries ? s.neverRead / s.entries : 0;
  return { domain, map: u.domains[domain]?.map ?? 0, search: u.domains[domain]?.search ?? 0, entries, sections };
}

/**
 * GET /v1/kb/usage/:domain: per-entry KB read counters joined with ledger dates, plus section sums computed at read time.
 * Counters come from kb-usage (totals, first/last, hits, wolves, kinds; no per-day history). Ledger dates come from the hub ledger via
 * readLedgerAsync (incremental, cached per process: only new lines are parsed) folded into a per-entry date index cached on the events array.
 *  created = first entry_written `create`; promoted = latest entry_written (create/merge/supersede); graduated = null (no ledger event marks it today).
 * Entries come from the domain's entry files (membershipOf: cached, no file opened for listed ids), so never-read entries appear with zeros.
 * Section sums: `entries`/`reads`/`hits`/`neverRead` include descendant sections; `lastRead`/`lastPromoted` are the max over the subtree.
 */
import { membershipOf, readLedgerAsync, readSections } from "@wolfpack/kb/librarian";
import type { KbEvent } from "@wolfpack/kb/shared";
import type { KbRoots } from "@wolfpack/kb/shared";
import type { KbUsage } from "./kb-usage.js";

export interface KbUsageEntry {
  id: string; sectionId: string | null; reads: number; hits: number; first: number | null; last: number | null; lastHit: number | null;
  wolves: Record<string, number>; kinds: Record<string, number>;
  created: string | null; promoted: string | null; graduated: string | null;
}
export interface KbUsageSection {
  id: string; title: string; parentId: string | null; entries: number; reads: number; hits: number; neverRead: number; neverReadShare: number;
  lastRead: number | null; lastPromoted: string | null;
}
export interface KbUsageReport { domain: string; map: number; search: number; entries: KbUsageEntry[]; sections: KbUsageSection[] }

interface Dates { created?: string; promoted?: string }
let cache: { events: readonly KbEvent[]; n: number; dates: Map<string, Dates> } | undefined;
function datesOf(events: readonly KbEvent[]): Map<string, Dates> {
  if (cache && cache.events === events && cache.n === events.length) return cache.dates;
  const dates = new Map<string, Dates>();
  for (const e of events) {
    if (e.t !== "entry_written") continue;
    const d = dates.get(e.entryId) ?? {};
    if (e.action === "create" && (!d.created || e.at < d.created)) d.created = e.at;
    if (!d.promoted || e.at > d.promoted) d.promoted = e.at;
    dates.set(e.entryId, d);
  }
  cache = { events, n: events.length, dates };
  return dates;
}

export async function kbUsageReport(roots: KbRoots, usage: KbUsage, domain: string): Promise<KbUsageReport> {
  const dates = datesOf(await readLedgerAsync(roots));
  const u = usage.getKbUsage(domain);
  const { map, unplaced } = membershipOf(roots, domain);
  const ids = [...map.keys(), ...unplaced].sort();
  const entries: KbUsageEntry[] = ids.map((id) => {
    const c = u.entries[id], d = dates.get(id);
    return { id, sectionId: map.get(id) ?? null, reads: c?.reads ?? 0, hits: c?.hits ?? 0, first: c && c.reads > 0 ? c.first : null, last: c && c.reads > 0 ? c.last : null, lastHit: c?.lastHit ?? null,
      wolves: c?.wolves ?? {}, kinds: c?.kinds ?? {}, created: d?.created ?? null, promoted: d?.promoted ?? null, graduated: null };
  });
  const tree = readSections(roots).filter((s) => (s as { domain?: string }).domain === domain || [...map.values()].includes(String(s.id)));
  const own = new Map<string, KbUsageSection>();
  for (const s of tree) own.set(String(s.id), { id: String(s.id), title: String(s.title ?? s.id), parentId: s.parent ? String(s.parent) : null, entries: 0, reads: 0, hits: 0, neverRead: 0, neverReadShare: 0, lastRead: null, lastPromoted: null });
  const add = (sec: KbUsageSection, e: KbUsageEntry): void => {
    sec.entries++; sec.reads += e.reads; sec.hits += e.hits; if (e.reads === 0) sec.neverRead++;
    if (e.last !== null && (sec.lastRead === null || e.last > sec.lastRead)) sec.lastRead = e.last;
    if (e.promoted && (sec.lastPromoted === null || e.promoted > sec.lastPromoted)) sec.lastPromoted = e.promoted;
  };
  for (const e of entries) {
    const seen = new Set<string>();
    for (let id = e.sectionId; id && own.has(id) && !seen.has(id); id = own.get(id)!.parentId) { seen.add(id); add(own.get(id)!, e); }
  }
  const sections = [...own.values()];
  for (const s of sections) s.neverReadShare = s.entries ? s.neverRead / s.entries : 0;
  return { domain, map: u.domains[domain]?.map ?? 0, search: u.domains[domain]?.search ?? 0, entries, sections };
}

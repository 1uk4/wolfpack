/**
 * KB read counters, folded from kb-read activity events (one event feeds the live map and these). Counters only, no event log:
 * per entry total reads, first/last read, reads per wolf and per thread kind; per domain one map counter and one search counter.
 * Entry ids, wolf names, thread kinds and timestamps only: never query text or content.
 *
 * File: `<dataDir>/ledger/kb-usage.json`, rewritten (atomic replace, async) at most every `flushMs` while dirty and once on close().
 * It sits beside the KB ledger and is part of `hubd export`. A missing or corrupt file starts the counters at zero.
 *
 * Undercount, never overcount: wolfd's per-thread throttle drops repeats of one target within 30 s; an event id seen twice
 * (publisher retry) is folded once. Search hits per entry are not known to the event, so searches count per domain only.
 */
import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { writeFileAtomic } from "@wolfpack/memory";
import type { ActivityEvent } from "@wolfpack/protocol";

export interface KbEntryUsage { domain?: string; reads: number; /** Times it was in a kb_search result. */ hits?: number; lastHit?: number; first: number; last: number; wolves: Record<string, number>; kinds: Record<string, number> }
export interface KbDomainUsage { map: number; search: number }
export interface KbUsageFile { v: 1; entries: Record<string, KbEntryUsage>; domains: Record<string, KbDomainUsage> }
export interface KbUsage {
  record(ev: ActivityEvent): void;
  /** Counters of one domain (its entries and map/search counts); no domain: everything. */
  getKbUsage(domain?: string): KbUsageFile;
  flush(): Promise<void>;
  close(): Promise<void>;
}

const MAX_ENTRIES = 50_000;
const SEEN_MAX = 2000;

function load(file: string): KbUsageFile {
  try {
    const j = JSON.parse(readFileSync(file, "utf8")) as Partial<KbUsageFile>;
    if (j && j.v === 1 && j.entries && typeof j.entries === "object" && j.domains && typeof j.domains === "object") return j as KbUsageFile;
  } catch { /* missing or corrupt: measurement restarts */ }
  return { v: 1, entries: {}, domains: {} };
}

export function createKbUsage(o: { file: string; flushMs?: number }): KbUsage {
  const data = load(o.file);
  const seen = new Set<string>();
  let dirty = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let writing: Promise<void> = Promise.resolve();

  const flush = (): Promise<void> => {
    if (timer) { clearTimeout(timer); timer = undefined; }
    if (!dirty) return writing;
    dirty = false;
    const body = JSON.stringify(data);
    writing = writing.then(async () => {
      try { await mkdir(dirname(o.file), { recursive: true }); await writeFileAtomic(o.file, body); }
      catch (e) { dirty = true; console.error("hubd: kb-usage write failed:", (e as Error)?.message); }
    });
    return writing;
  };
  const schedule = (): void => {
    dirty = true;
    if (timer) return;
    timer = setTimeout(() => { timer = undefined; void flush(); }, o.flushMs ?? 30_000);
    timer.unref?.();
  };
  const bump = (m: Record<string, number>, k: string): void => { m[k] = (m[k] ?? 0) + 1; };

  return {
    record(ev) {
      try {
        if (ev.verb !== "kb-read") return;
        if (seen.has(ev.id)) return;
        seen.add(ev.id);
        if (seen.size > SEEN_MAX) seen.delete(seen.values().next().value as string);
        const hits = ev.detail?.hits;
        if (hits?.length) {
          // A search-result tally (one per search): per-entry hits only. The start event already counted the search and the throttle never saw this one.
          for (const id of hits.slice(0, 10)) {
            const d = /^kb-(.+)-[A-Za-z0-9_.]+$/.exec(id)?.[1];
            let e = data.entries[id];
            if (!e) {
              if (Object.keys(data.entries).length >= MAX_ENTRIES) continue;
              e = data.entries[id] = { ...(d ? { domain: d } : {}), reads: 0, first: ev.ts, last: ev.ts, wolves: {}, kinds: {} };
            }
            e.hits = (e.hits ?? 0) + 1;
            e.lastHit = Math.max(e.lastHit ?? 0, ev.ts);
          }
          schedule();
          return;
        }
        if (!ev.target) return;
        const tool = ev.detail?.tool ?? "read";
        const domain = ev.target.domain ?? ev.domain;
        if (ev.target.kind === "domain") {
          if (tool === "read") return; // INDEX.md / _digest.json file reads: not a map or search call
          const d = (data.domains[ev.target.id] ??= { map: 0, search: 0 });
          d[tool]++;
        } else if (ev.target.kind === "kb-entry") {
          let e = data.entries[ev.target.id];
          if (!e) {
            if (Object.keys(data.entries).length >= MAX_ENTRIES) return;
            e = data.entries[ev.target.id] = { ...(domain ? { domain } : {}), reads: 0, first: ev.ts, last: ev.ts, wolves: {}, kinds: {} };
          }
          e.reads++;
          e.last = Math.max(e.last, ev.ts);
          bump(e.wolves, ev.actor.wolf ?? "?");
          bump(e.kinds, ev.detail?.threadKind ?? "unknown");
        } else return;
        schedule();
      } catch { /* never throws into ingest */ }
    },
    getKbUsage(domain) {
      if (!domain) return structuredClone(data);
      const entries: Record<string, KbEntryUsage> = {};
      for (const [id, e] of Object.entries(data.entries)) if (e.domain === domain) entries[id] = structuredClone(e);
      return { v: 1, entries, domains: data.domains[domain] ? { [domain]: { ...data.domains[domain]! } } : {} };
    },
    flush,
    close: flush,
  };
}

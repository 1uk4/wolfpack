/**
 * KB read counters, folded from kb-read activity events (one event feeds the live map and these). Counters only, no event log:
 * per entry total reads, first/last read, reads per wolf and per thread kind; per domain one map counter and one search counter.
 * Entry ids, wolf names, thread kinds and timestamps only: never query text or content.
 *
 * File: `<dataDir>/ledger/kb-usage.json`, rewritten (atomic replace, async) at most every `flushMs` while dirty and once on close().
 * It sits beside the KB ledger and is part of `hubd export`. A missing or corrupt file starts the counters at zero.
 *
 * Mostly undercount: wolfd's per-thread throttle drops repeats of one target within 30 s. Dedupe of an event id is best-effort (the last 2000
 * ids): a publisher retry arriving after that window can rarely overcount. Search hits per entry are not known to the event, so searches count per domain only.
 */
import { DAY_MS, dayCutoff } from "@wolfpack/kb-read";
import { dirname } from "node:path";
import { isSafeKbId } from "@wolfpack/kb-core";
import type { ActivityEvent } from "@wolfpack/protocol";
import { createSyncFilePort, type SyncFilePort } from "../../ports/sync-files.js";
import { createTextFilePort, type TextFilePort } from "../../ports/text-file.js";

interface KbEntryUsage {
  domain?: string;
  reads: number;
  /** Times it was in a kb_search result. */ hits?: number;
  lastHit?: number;
  first: number;
  last: number;
  /** Reads per UTC day index (floor(ms/86400000)), last 30 days only; sparse. */ days?: Record<string, number>;
  wolves: Record<string, number>;
  kinds: Record<string, number>;
}
interface KbDomainUsage {
  map: number;
  search: number;
}
interface KbUsageFile {
  v: 1;
  entries: Record<string, KbEntryUsage>;
  domains: Record<string, KbDomainUsage>;
}
export interface KbUsage {
  record(ev: ActivityEvent): void;
  /** Counters of one domain (its entries and map/search counts); no domain: everything. */
  getKbUsage(domain: string): KbUsageFile;
  flush(): Promise<void>;
  close(): Promise<void>;
}

const MAX_ENTRIES = 50_000;
const MAX_WOLF_LEN = 64;
const MAX_WOLVES_PER_ENTRY = 32;
const SEEN_MAX = 2000;
const pruneDays = (e: KbEntryUsage, now: number): void => {
  if (!e.days) return;
  const c = dayCutoff(now);
  for (const k of Object.keys(e.days)) if (Number(k) < c) delete e.days[k];
  if (!Object.keys(e.days).length) delete e.days;
};
const KINDS = new Set(["home", "feature", "subagent"]);
const TOOLS = new Set(["read", "map", "search"]);
const safeEntryId = (v: unknown): v is string => typeof v === "string" && v.startsWith("kb-") && isSafeKbId(v);
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const counts = (v: unknown): Record<string, number> | undefined => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const o: Record<string, number> = {};
  for (const [k, n] of Object.entries(v)) if (num(n) && n >= 0) o[k] = n;
  return o;
};

function load(file: string, files: SyncFilePort): KbUsageFile {
  const out: KbUsageFile = { v: 1, entries: {}, domains: {} };
  try {
    const j = JSON.parse(files.read(file) as string) as Partial<KbUsageFile>;
    if (!j || j.v !== 1 || !j.entries || typeof j.entries !== "object" || !j.domains || typeof j.domains !== "object") return out;
    for (const [id, raw] of Object.entries(j.entries)) {
      const e = raw as Partial<KbEntryUsage> | null;
      const days = counts(e?.days);
      const wolves = counts(e?.wolves),
        kinds = counts(e?.kinds);
      if (!e || !safeEntryId(id) || !num(e.reads) || !num(e.first) || !num(e.last) || !wolves || !kinds) continue; // bad entry: dropped
      out.entries[id] = {
        ...(typeof e.domain === "string" ? { domain: e.domain } : {}),
        reads: e.reads,
        ...(num(e.hits) ? { hits: e.hits } : {}),
        ...(num(e.lastHit) ? { lastHit: e.lastHit } : {}),
        first: e.first,
        last: e.last,
        ...(days && Object.keys(days).length ? { days } : {}),
        wolves,
        kinds,
      };
      pruneDays(out.entries[id]!, Date.now());
    }
    for (const [d, raw] of Object.entries(j.domains)) {
      const x = raw as Partial<KbDomainUsage> | null;
      if (x && num(x.map) && num(x.search)) out.domains[d] = { map: x.map, search: x.search };
    }
  } catch {
    /* missing or corrupt: measurement restarts */
  }
  return out;
}

export function createKbUsage(
  o: { file: string; flushMs?: number; /** The KB domains this hub knows; ids and domain counters outside them are ignored. */ domains?: () => string[] },
  deps: { files?: SyncFilePort; text?: TextFilePort } = {},
): KbUsage {
  const text = deps.text ?? createTextFilePort();
  const data = load(o.file, deps.files ?? createSyncFilePort());
  let count = Object.keys(data.entries).length; // running entry count
  const seen = new Set<string>();
  let dirty = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let writing: Promise<void> = Promise.resolve();

  const schedule = (): void => {
    dirty = true;
    if (timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      void flush();
    }, o.flushMs ?? 30_000);
    timer.unref?.();
  };
  const flush = (): Promise<void> => {
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (!dirty) return writing;
    dirty = false;
    const now = Date.now();
    for (const e of Object.values(data.entries)) pruneDays(e, now);
    const body = JSON.stringify(data);
    writing = writing.then(async () => {
      try {
        await text.ensureDir(dirname(o.file));
        await text.writeAtomic(o.file, body);
      } catch (e) {
        console.error("hubd: kb-usage write failed:", (e as Error)?.message);
        schedule();
      } // retry in the next window
    });
    return writing;
  };
  const bump = (m: Record<string, number>, k: string): void => {
    if (!(k in m) && Object.keys(m).length >= MAX_WOLVES_PER_ENTRY) k = "?";
    m[k] = (m[k] ?? 0) + 1;
  };
  const known = (): string[] => o.domains?.() ?? [];
  /** Longest known domain `d` with id starting `kb-<d>-`; undefined = ignore the id. */
  const domainOf = (id: string): string | undefined => {
    let best: string | undefined;
    for (const d of known()) if (id.startsWith(`kb-${d}-`) && id.length > d.length + 4 && (!best || d.length > best.length)) best = d;
    return best;
  };
  const entry = (id: string, domain: string, ts: number): KbEntryUsage | undefined => {
    let e = data.entries[id];
    if (!e) {
      if (count >= MAX_ENTRIES) return undefined;
      e = data.entries[id] = { domain, reads: 0, first: ts, last: ts, wolves: {}, kinds: {} };
      count++;
    }
    return e;
  };

  return {
    record(ev) {
      try {
        if (ev.verb !== "kb-read") return;
        if (seen.has(ev.id)) return;
        seen.add(ev.id);
        if (seen.size > SEEN_MAX) seen.delete(seen.values().next().value as string);
        const hits = ev.detail?.hits;
        if (hits?.length) {
          // A search-result tally (one per search): per-entry hits only. The start event already counted the search.
          let any = false;
          for (const id of hits.slice(0, 10)) {
            if (!safeEntryId(id)) continue;
            const d = domainOf(id);
            if (!d) continue;
            const e = entry(id, d, ev.ts);
            if (!e) continue;
            e.hits = (e.hits ?? 0) + 1;
            e.lastHit = Math.max(e.lastHit ?? 0, ev.ts);
            any = true;
          }
          if (any) schedule();
          return;
        }
        if (!ev.target) return;
        const tool = ev.detail?.tool ?? "read";
        if (!TOOLS.has(tool)) return;
        if (ev.target.kind === "domain") {
          if (tool !== "map" && tool !== "search") return; // INDEX.md / _digest.json file reads: not a map or search call
          if (!known().includes(ev.target.id)) return;
          const d = (data.domains[ev.target.id] ??= { map: 0, search: 0 });
          d[tool]++;
        } else if (ev.target.kind === "kb-entry") {
          if (!safeEntryId(ev.target.id)) return;
          const d = domainOf(ev.target.id);
          if (!d) return;
          const e = entry(ev.target.id, d, ev.ts);
          if (!e) return;
          e.reads++;
          const day = String(Math.floor(ev.ts / DAY_MS));
          (e.days ??= {})[day] = (e.days[day] ?? 0) + 1;
          pruneDays(e, Date.now());
          e.last = Math.max(e.last, ev.ts);
          bump(e.wolves, (ev.actor.wolf ?? "?").slice(0, MAX_WOLF_LEN)); // the actor is hub-verified against the publishing host (ingest allowed())
          bump(e.kinds, ev.detail?.threadKind && KINDS.has(ev.detail.threadKind) ? ev.detail.threadKind : "unknown");
        } else return;
        schedule();
      } catch {
        /* never throws into ingest */
      }
    },
    getKbUsage(domain) {
      const entries: Record<string, KbEntryUsage> = {};
      for (const [id, e] of Object.entries(data.entries)) if (e.domain === domain) entries[id] = structuredClone(e);
      return { v: 1, entries, domains: data.domains[domain] ? { [domain]: { ...data.domains[domain]! } } : {} };
    },
    flush,
    close: flush,
  };
}

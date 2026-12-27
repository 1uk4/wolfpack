/**
 * sweep-backlog — the sweep splits oversized sections by itself: ONE judgement per tick, shared by the landing sections and the backlog.
 *
 * Each tick (also one with an empty inbox) calls settleBacklog. Candidates: the sections this tick's entries landed in (deduped by
 * domain and section id, in landing order), then every other section whose direct entries exceed the split threshold and are due for
 * judgement (splitDue: never judged, or grown past a kept verdict), largest first (ties: shallower, then id). They are tried in order
 * with splitOneSection until one makes a judgement: the partitioner is called at most once per tick (a hard budget; the hub is 1 CPU
 * with a 30 s watchdog). A section judged "kept" is skipped until it grows (keptDirectCount), so the loop ends when nothing is due.
 *
 * Cost: a settled KB costs a few stat() calls per tick. A signature (_sections.json and each domain's entries dir mtime) of the last
 * settled state short-circuits the scan; a scan itself counts direct entries from the entry cache (sweep-split directCounts) and
 * reads vectors only when something is actually due.
 *
 * Failures: an infrastructure-class error (see classifyError) is rethrown, uncounted, for the host to back off on. Any other judgement
 * that throws is counted per section (landing or backlog alike). After BACKLOG_MAX_FAILURES the section is left
 * alone until the count expires (BACKLOG_FAILURE_TTL_MS, so a transient LLM outage does not park it until restart).
 *
 * Fallback alert: "a rebuild is due" (notifySplitDue / the onSplitDue hook) fires only for oversized sections the sweep gave up on
 * because their judgement keeps failing. A section kept whole by a verdict is settled, not stuck, and never alerts. Once per distinct
 * set of failed sections. Because failures expire after BACKLOG_FAILURE_TTL_MS, a section that still fails is retried and the alert
 * repeats about once an hour until the LLM or the data is fixed (or a rebuild is run); that is deliberate, not a loop to suppress.
 * A "skipped" outcome (due by the entry files, but nothing judgeable, e.g. entries not embedded yet) counts as a failure too. Failing to
 * load the inputs (makeDeps) is counted apart (depsFailures) and never blamed on a section.
 */
import type { KbRoots } from "@wolfpack/kb-store/shared";
import type { Section } from "@wolfpack/kb-core/knowledge";
import type { Partitioner } from "../tree/llm-split.js";
import type { EntryVector } from "../tree/route.js";
import { sectionsFileMtimeMs, entriesDirMtimeMs, listDomainDirs, hasEntriesDir } from "@wolfpack/kb-store/store";
import { classifyError } from "../state/backoff.js";
import { directCounts, invalidateDirectCounts, mergeVectors, splitDue, splitOneSection, type SplitOneDeps } from "./sweep-split.js";
import { notifySplitDue, type OversizeSection, type SplitDueHook } from "./sweep-replace.js";
import { DEFAULT_RULES, type TreeRules } from "../tree/tree-rules.js";

/** A section whose judgement threw this many times is left alone (until the failures expire) and counts as stuck. */
export const BACKLOG_MAX_FAILURES = 3;
/** A recorded failure is forgotten after this long. */
export const BACKLOG_FAILURE_TTL_MS = 60 * 60 * 1000;
/** Candidates tried per tick; only the first that reaches the partitioner is judged, the rest are cheap "not due" skips. */
const MAX_TRIES = 5;

interface State {
  sig?: string;
  settled: boolean;
  depsFailures: number;
  alerted?: string;
  failures: Map<string, { n: number; at: number }>;
}
const states = new Map<string, State>();
const stateOf = (roots: KbRoots): State => {
  let s = states.get(roots.kbBase);
  if (!s) states.set(roots.kbBase, (s = { settled: false, depsFailures: 0, failures: new Map() }));
  return s;
};

function signature(roots: KbRoots, domains: string[]): string {
  return [sectionsFileMtimeMs(roots), ...domains.map((d) => entriesDirMtimeMs(roots, d))].join("|");
}

export interface BacklogContext {
  roots: KbRoots;
  /** Reads the section tree (called only when the signature changed). */
  readSections: () => Section[];
  /** Builds the split deps; called only when a judgement may be made (loads the vectors lazily). */
  makeDeps: () => Promise<Omit<SplitOneDeps, "sections">>;
  rules?: TreeRules;
  notify?: (msg: string) => void;
  onSplitDue?: SplitDueHook;
  /** Sections already in memory (the sweep passes its own copy, which may hold this tick's changes). */
  sections?: Section[];
  /** Sections this tick's entries landed in: judged first. */
  landings?: Array<{ domain: string; sectionId: string }>;
  /** Vectors of this tick's landed entries; they replace the cached ones of the same entry. */
  extraVectors?: EntryVector[];
  /** Clock (ms), injectable for the failure expiry. */
  now?: () => number;
}

export interface BacklogResult {
  sections?: Section[];
  splitDomain?: string;
}

export async function settleBacklog(ctx: BacklogContext): Promise<BacklogResult> {
  const { roots, notify } = ctx;
  const rules = ctx.rules ?? DEFAULT_RULES;
  const now = (ctx.now ?? Date.now)();
  const st = stateOf(roots);
  let expired = false;
  for (const [k, f] of st.failures)
    if (now - f.at >= BACKLOG_FAILURE_TTL_MS) {
      st.failures.delete(k);
      expired = true;
    }
  const domains = listDomainDirs(roots).filter((d) => !d.startsWith(".") && hasEntriesDir(roots, d));
  const landings = ctx.landings ?? [];
  if (!ctx.sections && !landings.length && st.settled && !expired && st.failures.size === 0 && st.sig === signature(roots, domains)) return {}; // idle
  const sections = ctx.sections ?? ctx.readSections();
  const withDomain = new Set(sections.map((s) => String(s.domain)));

  type Cand = { domain: string; sec: Section; n: number };
  const oversized: Cand[] = [];
  for (const domain of domains) {
    if (!withDomain.has(domain)) continue;
    const byId = await directCounts(roots, domain);
    for (const sec of sections) {
      if (String(sec.domain) !== domain) continue;
      const n = byId.get(String(sec.id)) ?? 0;
      if (n > rules.splitAbove) oversized.push({ domain, sec, n });
    }
  }
  const keyOf = (domain: string, id: string) => `${domain}|${id}`;
  const failed = (domain: string, id: string) => (st.failures.get(keyOf(domain, id))?.n ?? 0) >= BACKLOG_MAX_FAILURES;
  const backlog = oversized
    .filter((c) => splitDue(c.sec, c.n, rules) && !failed(c.domain, String(c.sec.id)))
    .sort((a, b) => b.n - a.n || a.sec.depth - b.sec.depth || (String(a.sec.id) < String(b.sec.id) ? -1 : 1));
  // Candidates: only sections that are due (cheap count check, no I/O beyond the cached counts), landing sections first, then the
  // backlog. Filtering BEFORE the MAX_TRIES slice keeps not-due landings from using up the tries.
  const dueKeys = new Set(backlog.map((c) => keyOf(c.domain, String(c.sec.id))));
  const order: Array<{ domain: string; id: string }> = [];
  const seen = new Set<string>();
  for (const l of landings) {
    const k = keyOf(l.domain, l.sectionId);
    if (dueKeys.has(k) && !seen.has(k)) {
      seen.add(k);
      order.push({ domain: l.domain, id: l.sectionId });
    }
  }
  for (const c of backlog) {
    const k = keyOf(c.domain, String(c.sec.id));
    if (!seen.has(k)) {
      seen.add(k);
      order.push({ domain: c.domain, id: String(c.sec.id) });
    }
  }
  const fail = (domain: string, id: string, why: string) => {
    const k = keyOf(domain, id);
    const n = (st.failures.get(k)?.n ?? 0) + 1;
    st.failures.set(k, { n, at: now });
    notify?.(`sweep: split of ${id} did not settle (${n}/${BACKLOG_MAX_FAILURES}): ${why}`);
  };

  let out: BacklogResult = {};
  let split = false;
  let judgements = 0;
  if (order.length) {
    let deps: Omit<SplitOneDeps, "sections"> | undefined;
    let current = sections;
    for (const c of order.slice(0, MAX_TRIES)) {
      if (!deps) {
        // Loading the vectors failing is not the section's fault: counted apart, never toward a section's failures.
        try {
          const d = await ctx.makeDeps();
          const inner: Partitioner | undefined = d.partitioner;
          deps = {
            ...d,
            vectors: mergeVectors(d.vectors, ctx.extraVectors ?? []),
            partitioner:
              inner &&
              (async (a) => {
                judgements++;
                return inner(a);
              }),
          };
        } catch (err) {
          if (classifyError(err) === "infra") throw err; // an outage (embedder, disk, network) is the host's to back off on, not a failure of anything here
          st.depsFailures++;
          notify?.(`sweep: backlog could not load its inputs (${st.depsFailures} in a row): ${err instanceof Error ? err.message : String(err)}`);
          break;
        }
      }
      st.depsFailures = 0;
      try {
        const r = await splitOneSection({ ...deps, sections: current, rules, notify }, c.domain, c.id);
        current = r.sections;
        if (r.outcome === "split") {
          split = true;
          out = { sections: current, splitDomain: c.domain };
          break;
        }
        if (r.outcome === "kept") {
          out = { sections: current };
          break;
        }
        // "skipped": it was due by the files but nothing could be judged (e.g. its entries are not embedded). Counted like a failure
        // so it ends up in the fallback alert instead of staying oversized silently.
        fail(c.domain, c.id, "nothing to judge");
        if (judgements > 0) break; // the tick's judgement budget is spent
      } catch (err) {
        invalidateDirectCounts(roots, c.domain);
        if (classifyError(err) === "infra") throw err; // never counted toward the section's failures (and so never toward the split-due alert)
        fail(c.domain, c.id, err instanceof Error ? err.message : String(err));
        break; // one judgement per tick, failed or not
      }
    }
  }

  if (split) {
    st.settled = false;
    st.alerted = undefined;
    return out;
  }
  // Stuck = oversized sections whose judgement keeps failing. A section kept whole by a verdict is settled and never alerts.
  const stuck: OversizeSection[] = oversized
    .filter((c) => failed(c.domain, String(c.sec.id)))
    .map((c) => ({ id: String(c.sec.id), domain: c.domain, count: c.n, threshold: rules.splitAbove }));
  const key = stuck.map((s) => `${s.domain}/${s.id}`).join(",");
  if (!stuck.length) st.alerted = undefined;
  else if (st.alerted !== key) {
    st.alerted = key;
    void notifySplitDue(notify, stuck, ctx.onSplitDue, rules.splitAbove);
  }
  st.settled = judgements === 0 && !out.sections && st.depsFailures === 0; // inputs failing, or a judgement made: rescan next tick
  st.sig = signature(roots, domains);
  return out;
}

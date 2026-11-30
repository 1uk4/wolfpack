/**
 * sweep-backlog — the sweep settles oversized sections by itself, one split per tick.
 *
 * Each tick (also one with an empty inbox) that did not already split a landing section calls settleBacklog: it finds the sections
 * whose direct entries exceed the split threshold and are due for judgement (splitDue: never judged, or grown past a kept verdict),
 * orders them largest first (ties: shallower, then id), and judges the first with splitOneSection. At most ONE split per tick.
 * A section judged "kept" is skipped until it grows (keptDirectCount), so the loop ends when no section is due.
 *
 * Cost: a settled KB costs a few stat() calls per tick. A signature (_sections.json and each domain's entries dir mtime) of the
 * last settled state short-circuits the scan; a scan itself counts direct entries from the entry cache and the counts are reused
 * while the entries dir is unchanged (10 min at most).
 *
 * Fallback alert: "a rebuild is due" (notifySplitDue / the onSplitDue hook) fires only when oversized sections remain that the sweep
 * could not settle (kept whole, or failing) for BACKLOG_STALL_TICKS ticks in a row without a split. Once per distinct set of
 * sections; a split or a changed set resets it.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { entriesDir, type KbRoots } from "../shared/index.js";
import type { Section } from "../schema/knowledge.js";
import { listEntryFiles, readEntryCached } from "./entry-cache.js";
import { sectionsFile } from "./sections.js";
import { splitDue, splitOneSection, type SplitOneDeps } from "./sweep-split.js";
import { notifySplitDue, type OversizeSection, type SplitDueHook } from "./sweep-replace.js";
import { DEFAULT_RULES, type TreeRules } from "./tree-rules.js";

/** Ticks in a row with oversized sections left and no split before the "rebuild is due" fallback fires. */
export const BACKLOG_STALL_TICKS = 3;
/** A section whose judgement threw this many times is left alone (counts as unsettled). */
export const BACKLOG_MAX_FAILURES = 3;
/** Judgements per tick: one split ends the tick; "skipped" verdicts (no LLM verdict) may try the next candidate. */
const MAX_TRIES = 3;
const COUNT_TTL_MS = 10 * 60 * 1000;

interface State { sig?: string; settled: boolean; stall: number; alerted?: string; failures: Map<string, number> }
const states = new Map<string, State>();
const counts = new Map<string, { mtime: number; at: number; byId: Map<string, number> }>();
const stateOf = (roots: KbRoots): State => {
  let s = states.get(roots.kbBase);
  if (!s) states.set(roots.kbBase, (s = { settled: false, stall: 0, failures: new Map() }));
  return s;
};

const mtime = (p: string): number => { try { return statSync(p).mtimeMs; } catch { return 0; } };
function signature(roots: KbRoots, domains: string[]): string {
  return [mtime(sectionsFile(roots)), ...domains.map((d) => mtime(entriesDir(roots, d)))].join("|");
}

/** Direct (ungrouped) entry count per section id of a domain. */
function directCounts(roots: KbRoots, domain: string): Map<string, number> {
  const dir = entriesDir(roots, domain);
  const key = `${roots.kbBase}|${domain}`;
  const m = mtime(dir);
  const hit = counts.get(key);
  if (hit && hit.mtime === m && Date.now() - hit.at < COUNT_TTL_MS) return hit.byId;
  const byId = new Map<string, number>();
  if (existsSync(dir)) for (const f of listEntryFiles(dir)) {
    if (f.startsWith(".")) continue;
    try {
      const e = readEntryCached(join(dir, f));
      if (!e || e.group()) continue;
      const sec = String(e.fields.section ?? "");
      if (sec) byId.set(sec, (byId.get(sec) ?? 0) + 1);
    } catch { continue; }
  }
  counts.set(key, { mtime: m, at: Date.now(), byId });
  return byId;
}

export interface BacklogContext {
  roots: KbRoots;
  /** Reads the section tree (called only when the signature changed). */
  readSections: () => Section[];
  /** Builds the split deps for a domain; called only when something is due (loads the vectors lazily). */
  makeDeps: (sections: Section[]) => Promise<Omit<SplitOneDeps, "sections">>;
  rules?: TreeRules;
  notify?: (msg: string) => void;
  onSplitDue?: SplitDueHook;
  /** Sections already in memory (the sweep passes its own copy, which may hold this tick's changes). */
  sections?: Section[];
}

export interface BacklogResult { sections?: Section[]; splitDomain?: string }

export async function settleBacklog(ctx: BacklogContext): Promise<BacklogResult> {
  const { roots, notify } = ctx;
  const rules = ctx.rules ?? DEFAULT_RULES;
  const st = stateOf(roots);
  const dRoot = join(roots.kbBase, "domains");
  const domains = existsSync(dRoot) ? readdirSync(dRoot).filter((d) => !d.startsWith(".") && existsSync(entriesDir(roots, d))).sort() : [];
  if (!ctx.sections) {
    const sig = signature(roots, domains);
    if (st.settled && st.sig === sig) return {}; // idle: nothing changed since the last settled scan
  }
  const sections = ctx.sections ?? ctx.readSections();
  const withDomain = new Set(sections.map((s) => String(s.domain)));

  type Cand = { domain: string; sec: Section; n: number };
  const oversized: Cand[] = [];
  for (const domain of domains) {
    if (!withDomain.has(domain)) continue;
    const byId = directCounts(roots, domain);
    for (const sec of sections) {
      if (String(sec.domain) !== domain) continue;
      const n = byId.get(String(sec.id)) ?? 0;
      if (n > rules.splitAbove) oversized.push({ domain, sec, n });
    }
  }
  const failed = (c: Cand) => (st.failures.get(`${c.domain}|${c.sec.id}`) ?? 0) >= BACKLOG_MAX_FAILURES;
  const due = oversized
    .filter((c) => splitDue(c.sec, c.n, rules) && !failed(c))
    .sort((a, b) => b.n - a.n || a.sec.depth - b.sec.depth || (String(a.sec.id) < String(b.sec.id) ? -1 : 1));

  let out: BacklogResult = {};
  let split = false;
  if (due.length) {
    let deps: Omit<SplitOneDeps, "sections"> | undefined;
    let current = sections;
    for (const c of due.slice(0, MAX_TRIES)) {
      try {
        deps ??= await ctx.makeDeps(sections);
        const r = await splitOneSection({ ...deps, sections: current, rules, notify }, c.domain, String(c.sec.id));
        current = r.sections;
        if (r.outcome === "split") {
          split = true;
          counts.delete(`${roots.kbBase}|${c.domain}`);
          out = { sections: current, splitDomain: c.domain };
          break;
        }
        if (r.outcome === "kept") { out = { sections: current }; break; } // one judgement per tick
      } catch (err) {
        const k = `${c.domain}|${c.sec.id}`;
        st.failures.set(k, (st.failures.get(k) ?? 0) + 1);
        notify?.(`sweep: backlog split of ${c.sec.id} failed (${st.failures.get(k)}/${BACKLOG_MAX_FAILURES}): ${err instanceof Error ? err.message : String(err)}`);
        break;
      }
    }
  }

  if (split) {
    st.stall = 0;
    st.settled = false;
    return out;
  }
  // No split this tick. Oversized sections still there (kept whole or failing) are what a rebuild might still help.
  const after = out.sections ?? sections;
  const stuck: OversizeSection[] = oversized
    .filter((c) => { const live = after.find((s) => String(s.id) === String(c.sec.id)); return !live || !splitDue(live, c.n, rules) || failed(c); })
    .map((c) => ({ id: String(c.sec.id), domain: c.domain, count: c.n, threshold: rules.splitAbove }));
  if (!stuck.length) { st.stall = 0; st.alerted = undefined; } else st.stall++;
  const key = stuck.map((s) => `${s.domain}/${s.id}`).join(",");
  let alerted = false;
  if (stuck.length && st.stall >= BACKLOG_STALL_TICKS && st.alerted !== key) {
    st.alerted = key;
    alerted = true;
    void notifySplitDue(notify, stuck, ctx.onSplitDue, rules.splitAbove);
  }
  // Settled: nothing due any more, and a stuck set has been reported (or there is none).
  const settledNow = !due.length;
  st.settled = settledNow && (!stuck.length || alerted || st.alerted === key);
  st.sig = signature(roots, domains);
  return out;
}

/**
 * sweep — the KB sweep: hierarchical section-tree placement.
 *
 * The one and only KB sweep (v1 retired).
 *
 * First-cut bring-up pipeline (entry-first, reachability never gated):
 *   intake → embed → placeEntry → (classifyToSection fallback) → produceEntry
 *          → commitEntry → record events → renderDomainDigest → persist
 *
 * Tree REORGANIZATION (splitAsParentChild / placeEntry / shouldMerge) runs as a
 * separate maintenance pass and inside the migration backfill, where per-section
 * member vectors are marshaled. It only reorganizes LIVE entries; it never gates
 * reachability. See docs/kb-implementation.md §Phase 5.
 */
import { patchSourceProperties, sourceDiffers, withSourceProperties } from "../produce/source-props.js";
import { listDomainDirs, listEntryIds } from "../../store/index.js";
import { dirname, join } from "node:path";
import { parseFrontmatter, SWEEP } from "@wolfpack/engine";
import { type KbEvent, type ParsedContribution, ev, now, contentHash } from "../../shared/index.js";
import { writeIntent, clearIntent, replayIntent, intentDigest, intentWrittenCount } from "../../store/index.js";
import { renderEntry } from "../produce/commit.js";
import { readLedger, readLedgerAsync, seenHashes, foldRegistry } from "../../store/index.js";
import { drainInbox, countPending, DEFAULT_LANE, requeueOverflow } from "../intake.js";
import { defaultSweepWriter, type SweepWriter } from "./sweep-writer.js";
import { createEmbedder, embedInput, entrySummary, cosine, type Embedder } from "../state/embed.js";
import { anchorIndex, anchorOf, oldHubFor } from "../../store/index.js";
import { type EntryVector } from "../tree/route.js";
import { placeEntry } from "../tree/section-tree.js";
import { computeCentroid, type EntryWithVector as EWV } from "../tree/hierarchy.js";
import { createOracles } from "../produce/oracles.js";
import { survivorOf } from "../../store/index.js";
import { lookupAlias, applyAliasRoute, aliasClaim, claimHashes } from "./sweep-alias.js";
import { maxMergeTargetCharsFor, mergeSizeLimit, exemptFromSizeGuard, notifyKeptOversize, shouldRoutePlacement } from "./sweep-size.js";
import { replaceMisfits, type SplitDueHook } from "./sweep-replace.js";
import { settleBacklog } from "./sweep-backlog.js";
import type { TreeRules } from "../tree/tree-rules.js";
import { engineNamer, type Namer } from "../rebuild/rebuild.js";
import { enginePartitioner, fileSplitCache, type Partitioner, type SplitCache } from "../tree/llm-split.js";
import { placeUnplaced } from "./sweep-unplaced.js";
import { stripSectionLines } from "./sweep-strip.js";
import { ancestorRepairEnabled, repairAncestorsAfterSweep } from "./sweep-ancestors.js";
import { produceEntry, produceVerbatim, type ProduceEntryInput } from "../produce/produce.js";
import { type VerbatimResult } from "../produce/produce-verbatim.js";
import { historyChildIdOf, withDetail, writeHistoryChild } from "../../store/index.js";
import { supersededIds } from "../reorg/preserve.js";
import { withKbLock, KbLockBusy } from "../../store/index.js";
import { tryRecoverAndRender, badJournalNote } from "../rebuild/rebuild-recover.js";
import { readEntryMarkdown } from "../produce/commit.js";
import { readDeclaredDomains, describeGateSource, isDeclared } from "../produce/domains.js";
import { readSections, ensureEntryIds, applyPlacedEvents, reconcileEntryIds, sectionIndexOf, membershipOf } from "../../store/index.js";
import { isGenericSectionLabel, hasGenericSplitSuffix } from "../tree/section-labels.js";
import { withBudget, BudgetExceeded, recordFailure, recordOverrun, clearAttempts, park } from "../state/park.js";
import { classifyError, shouldParkNow, backoffRemainingMs, noteInfraFailure, noteSweepSuccess, type Alert } from "../state/backoff.js";
import { writeCurrent, clearCurrent } from "../state/progress.js";
import { queueWorkLink, workIdOfTopic } from "../produce/work-links.js";
import {
  DomainId,
  SectionId,
  Slug,
  IsoDate,
  type Section,
  type Placement,
  type RelationResolver,
} from "../../schema/knowledge.js";
import type { Engine } from "@wolfpack/engine";
import { performance } from "node:perf_hooks";
import type { Timings } from "./timings.js";

/** Sections of a domain, closest centroid first. */
function domainSectionsByFit(sections: Section[], domain: string, vec: number[]): Section[] {
  return sections
    .filter((s) => s.domain === domain && Array.isArray(s.centroid) && s.centroid.length === vec.length)
    .sort((a, b) => cosine(vec, b.centroid as number[]) - cosine(vec, a.centroid as number[]));
}
import { type KbRoots, type DecisionSummary, type DecisionRouting } from "../../shared/index.js";
export { requeueOverflow };

/** Structured sweep progress for hosts that surface it (wolfd's event stream). Metadata only. */
export type SweepEvent =
  | { type: "started"; pending: number }
  | { type: "item"; from: string; denTopicId: string; outcome: "create" | "merge" | "reject" | "parked"; entryId?: string; decision?: DecisionSummary };

/** The merge tuning a host may override per tick (the hub's KB settings); each absent value falls back to SWEEP. */
export interface SweepTuning {
  mergeLow: number;
  mergeHigh: number;
  mergeMargin: number;
  nearMissScore: number;
  mergeCandidates: number;
  /** Merge-target size limit in chars (default: the sweep's own guard, 2x BODY_CAP or KB_MAX_MERGE_TARGET_CHARS). */
  mergeSizeLimit?: number;
}

export interface SweepContext {
  /** Effective merge tuning (default: SWEEP). */
  tuning?: Partial<SweepTuning>;
  engine: Engine;
  roots: KbRoots;
  /** The declared-domain gate (runSweepTick always sets it). Unset: readDeclaredDomains(roots); null: unconstrained. */
  declared?: ReadonlySet<string> | null;
  /** Load current entry vectors (from cache). Injected for testability. */
  loadEntryVectors: () => Promise<EntryVector[]>;
  /** The tick's embedder, built on first use so a run with nothing to embed
   *  never reads the vector cache (default: a new one). */
  getEmbedder?: () => Embedder;
  notify?: (msg: string) => void;
  /** Messages worth a human's attention (sweep paused/recovered, item parked).
   *  Unlike notify (progress chatter), these are sent to Telegram. */
  alert?: Alert;
  /** Time budget for the run's one contribution (default SWEEP.runBudgetMs).
   *  A test seam: lets tests exercise parking without waiting minutes. */
  budgetMs?: number;
  /** The caller's outer budget: when it aborts, the sweep stops at the next item boundary and cancels the engine call in flight. */
  signal?: AbortSignal;
  /** Called when the run starts real work ("started", once) and when a contribution ends in create/merge/reject/parked
   *  ("item"). Never called for an empty inbox. A throwing callback is ignored. */
  onEvent?: (event: SweepEvent) => void;
  /** Intake role re-check: a reason when the contributor may no longer contribute (the item is parked with it), else undefined. */
  contributeGate?: (c: ParsedContribution) => string | undefined;
  /** The lane under the ops root holding `<wolf>/*.md` (default `inbox`; hubd's is `contributions`). */
  lane?: string;
  /** Where the sweep's writes go (default: straight to disk; see sweep-writer.ts). */
  writer?: SweepWriter;
  /** An empty or all-duplicate inbox still advances the split backlog (default true; the tick passes false for wolf-side sweeps). */
  idleBacklog?: boolean;
  /** The tick's once-per-tick ledger read (memoized by the caller, so vectors and sweep parse the file once). Default: read it. */
  readLog?: () => KbEvent[] | Promise<KbEvent[]>;
  /** Step timings for the tick's one log line (see timings.ts). */
  timings?: Timings;
  /** Host hook: a domain has parent sections over the split threshold. Called once per domain per sweep, never awaited; a throw is logged and ignored. */
  onSplitDue?: SplitDueHook;
  /** Re-placement of misfit entries (replaceMisfits): default TRUE = only log the planned moves; false writes them. */
  replaceDryRun?: boolean;
  /** Split rule inputs (default: the rebuild's). The partitioner proposes groups, the namer names the new sections (default: the engine). Test seams. */
  partitioner?: Partitioner;
  namer?: Namer;
  splitCache?: SplitCache;
  splitRules?: TreeRules;
  /** Clock (ms) for the split-failure expiry; tests inject it. */
  now?: () => number;
}

/** One contribution the sweep could not commit, with a human-readable reason. */
export interface SweepFailure {
  from: string;
  denTopicId: string;
  reason: string;
}

export interface SweepResult {
  processed: number;
  created: number;
  merged: number;
  rejected: number;
  errors: number;
  unclassified: number;
  /** Domains where an entry was created or merged (the post-sweep reorg's scope). */
  touchedDomains: string[];
  /** Per-contribution failures (concise reasons), so callers can surface them
   *  instead of leaving them buried in notify() log lines. Still in the inbox. */
  failures: SweepFailure[];
  /** Contributions moved to parked/ this run (over budget or out of attempts). */
  parked: SweepFailure[];
  /** Contributions left in the inbox after this run (await next tick). */
  remaining: number;
  /** Set when the tick did no work because of an outage: skipped inside the
   *  backoff window, or an infrastructure error just started/extended it. */
  paused?: string;
  /** Set while a quarantined rebuild journal (.rebuild-journal.bad) is present: an operator must look at it. */
  journalBad?: string;
}

/** Turn a thrown error — especially a ZodError — into a short, readable reason.
 *  Raw ZodError messages are multi-line JSON blobs; collapse them to a compact
 *  `path: message` list so a skip is legible at a glance. */
export function cleanError(err: unknown): string {
  const issuesOf = (v: unknown): string | null => {
    const arr = (v as { issues?: unknown })?.issues ?? v;
    if (!Array.isArray(arr)) return null;
    return arr
      .map((i: { path?: unknown[]; message?: string }) =>
        `${(i.path ?? []).join(".") || "(root)"}: ${i.message ?? "invalid"}`
      )
      .join("; ");
  };
  // ZodError instance, or an Error whose .message is a JSON issues array.
  const direct = issuesOf(err);
  if (direct) return direct.slice(0, 240);
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.trim().startsWith("[")) {
    try {
      const parsed = issuesOf(JSON.parse(msg));
      if (parsed) return parsed.slice(0, 240);
    } catch {
      /* not JSON — fall through */
    }
  }
  return msg.split("\n")[0].slice(0, 240);
}

/** Generate a fresh SectionId: sec-<domain>-<6 alphanumerics>. */
function mkSectionId(domain: string): SectionId {
  const chars = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
  let tail = "";
  for (let i = 0; i < 6; i++) tail += chars[Math.floor(Math.random() * chars.length)];
  // Domain is sanitized to the brand's [a-z0-9-] alphabet by DomainId elsewhere.
  return SectionId.parse(`sec-${domain}-${tail}`);
}

/** The contribution's title: the first H1 of the den topic, else its den topic id. */
export function contributionTitle(c: Pick<ParsedContribution, "body" | "denTopicId">): string {
  const h1 = /^#\s+(.+)$/m.exec(c.body ?? "");
  return (h1?.[1] ?? c.denTopicId.replace(/[-_]+/g, " ")).trim();
}

/** What to do with a contribution that has no alias: from the top-3 scores. */
export type MergeBand =
  | { kind: "create" }
  | { kind: "merge"; id: string }
  | { kind: "ask" };

/**
 * The score band (SWEEP.mergeLow/mergeHigh/mergeMargin): clearly different →
 * create; clearly the same with a clear lead over the runner-up → merge; else
 * ask the LLM. `ranked` is best first.
 */
export function mergeBand(ranked: Array<{ id: string; score: number }>, t: Pick<SweepTuning, "mergeLow" | "mergeHigh" | "mergeMargin"> = SWEEP): MergeBand {
  const top = ranked[0];
  if (!top || top.score < t.mergeLow) return { kind: "create" };
  const lead = top.score - (ranked[1]?.score ?? 0);
  if (top.score >= t.mergeHigh && lead >= t.mergeMargin) return { kind: "merge", id: top.id };
  return { kind: "ask" };
}

/** How a contribution was routed; written to its receipt as `routing:` JSON. */
export interface RoutingRecord {
  route: "alias" | "anchor" | "similarity" | "new";
  /** The entry written (set on commit). With a split it is the first of `targets`. */
  target?: string;
  /** Every entry the contribution produced, in order (main entry first, then a split-out overflow). */
  targets?: string[];
  /** Top-3 similarity candidates (best first). */
  candidates: Array<{ id: string; score: number }>;
  band?: string;
  subject?: { match: string; valid: boolean; reason?: string };
  /** The near-miss second check (full bodies) that ran before a create. */
  confirm?: { candidate: string; score: number; merge: boolean; valid: boolean; reason?: string };
  /** The entry distill named for this contribution. */
  targetHint?: string;
  domainMismatch?: { hint: string; entry: string };
  warning?: string;
  /** The second subject produce split out, and how it was routed. */
  overflow?: {
    title: string;
    denTopicId: string;
    target?: string;
    action?: string;
    route: string;
    candidates?: Array<{ id: string; score: number }>;
    band?: string;
    subject?: { match: string; valid: boolean; reason?: string };
    confirm?: RoutingRecord["confirm"];
    error?: string;
  };
}

/** The RoutingRecord fields the decision event carries (the same object the receipt gets; nothing recomputed). */
export function routingSummary(r: RoutingRecord, target?: string): DecisionRouting {
  const t = target ?? r.target;
  return {
    route: r.route,
    candidates: r.candidates.map((x) => ({ ...x })),
    ...(r.band !== undefined ? { band: r.band } : {}),
    ...(r.subject ? { subject: r.subject } : {}),
    ...(r.confirm ? { confirm: r.confirm } : {}),
    ...(t ? { target: t } : {}),
    ...(r.warning ? { warning: r.warning } : {}),
  };
}

/** Ids of every live entry in every domain (a directory listing). */
export function liveEntryIds(roots: KbRoots): Set<string> {
  const ids = new Set<string>();
  for (const d of listDomainDirs(roots)) for (const id of listEntryIds(roots, d)) ids.add(id);
  return ids;
}

/** `id` if it is a live entry, else the live entry its retirement chain ends at, else null. */
export function liveSurvivor(log: KbEvent[], live: ReadonlySet<string>, id: string): string | null {
  let cur: string | null = id;
  for (let hops = 0; cur && hops < 5; hops++) {
    if (live.has(cur)) return cur;
    cur = survivorOf(log, cur);
  }
  return null;
}

/** The contribution for a second subject split out of `c` (its own den topic id: the alias of `c` stays on the main entry). */
export function overflowContribution(
  c: ParsedContribution,
  o: { title: string; summary: string; body: string },
  domain: string
): ParsedContribution {
  const slug = o.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "overflow";
  const body = `# ${o.title}\n\n${o.summary}\n\n${o.body}`.trim();
  return {
    ...c,
    denTopicId: `${c.denTopicId}~split-${slug}`,
    change: "create",
    contentHash: contentHash(body),
    prevHash: null,
    domainHint: domain,
    summary: o.summary,
    body,
    anchor: undefined,
    target: undefined,
    filePath: join(dirname(c.filePath), `${c.denTopicId}~split-${slug}.md`),
  };
}


/** Clamp a routing score into the Placement.fit [0,1] range. Guards against a
 *  cosine FP overshoot (>1) or a reused _unplaced score (<0) hard-failing the
 *  whole contribution at schema-parse time. */
function clampFit(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

/**
 * The KB sweep: hierarchical section-tree placement.
 */
/**
 * Sweep the inbox. Holds the KB write lock; if a reorg/rebuild holds it, this
 * run is skipped (the next tick picks the inbox up).
 */
export async function sweep(ctx: SweepContext): Promise<SweepResult> {
  try {
    const r = await withKbLock(ctx.roots, () => sweepUnlocked(ctx));
    const bad = badJournalNote(ctx.roots);
    return bad && !r.journalBad ? { ...r, journalBad: bad } : r;
  } catch (err) {
    if (!(err instanceof KbLockBusy)) throw err;
    ctx.notify?.("sweep: skipped, the KB is busy (a reorg or rebuild is running)");
    return emptyResult();
  }
}

export function emptyResult(): SweepResult {
  return {
    processed: 0, created: 0, merged: 0, rejected: 0, errors: 0,
    unclassified: 0, touchedDomains: [], failures: [], parked: [], remaining: 0,
  };
}

async function sweepUnlocked(ctx: SweepContext): Promise<SweepResult> {
  const { engine, roots } = ctx;
  const lane = ctx.lane ?? DEFAULT_LANE;
  const w = ctx.writer ?? defaultSweepWriter;
  // A rebuild that crashed after its journal is finished first, under the lock (idempotent; a no-op without a journal).
  const recovery = tryRecoverAndRender(roots, ctx.notify);
  if (recovery.failed) {
    // Never place entries into a tree that may be half-committed: skip the run, the inbox waits.
    return { ...emptyResult(), remaining: countPending(roots.opsRoot, { lane }).total, paused: recovery.failed, journalBad: badJournalNote(roots) };
  }
  const budgetMs = ctx.budgetMs ?? SWEEP.runBudgetMs;

  // Backlog step (sweep-backlog.ts): split ONE oversized section per tick. A settled KB costs a few stat() calls.
  // `own` = the caller's in-memory tree and extra vectors (the placement path); the idle path reads them itself.
  const backlog = async (own?: { sections: Section[]; vectors: EntryVector[]; extra: EntryVector[]; landings: Array<{ domain: string; sectionId: string }> }): Promise<{ sections?: Section[]; splitDomain?: string }> => {
    if (ctx.signal?.aborted) return {};
    try {
      return await settleBacklog({
        roots, sections: own?.sections, rules: ctx.splitRules, notify: ctx.notify, onSplitDue: ctx.onSplitDue, now: ctx.now,
        landings: own?.landings, extraVectors: own?.extra,
        readSections: () => readSections(roots),
        makeDeps: async () => ({
          roots, writer: w, vectors: own?.vectors ?? await ctx.loadEntryVectors(), rules: ctx.splitRules,
          namer: ctx.namer ?? engineNamer(ctx.engine), partitioner: ctx.partitioner ?? enginePartitioner(ctx.engine),
          cache: ctx.splitCache ?? fileSplitCache(join(roots.denLocal, "split-cache.json")), notify: ctx.notify,
        }),
      });
    } catch (err) {
      // An idle tick (nothing placed) has nothing to lose: an infra error goes to the tick, which backs off. After a placement it is
      // skipped, so the committed item is still reported.
      if (!own && classifyError(err) === "infra") throw err;
      ctx.notify?.(`sweep: backlog step failed (skipped): ${cleanError(err)}`);
      return {};
    }
  };
  // An empty (or all-duplicate) inbox still advances the backlog; a split is rendered and committed here.
  const idleBacklog = async (): Promise<SweepResult> => {
    // Heal first: an idle hub never reaches the tick-start reconcile below, so entryIds would stay unwritten on a quiet KB.
    // Writes only when something disagreed (the ~1 MB snapshot is not rewritten on a healthy tree), through the writer's merged (locked) write.
    try {
      const tree = readSections(roots);
      const domains = new Set(tree.map((s) => String(s.domain)));
      if (tree.length && reconcileEntryIds(roots, tree, domains) > 0) {
        await w.writeSectionsMerged(roots, tree, domains);
        ctx.notify?.("sweep: idle tick re-derived entryIds from the section lines");
      }
    } catch (err) {
      ctx.notify?.(`sweep: idle membership heal failed (next tick retries): ${cleanError(err)}`);
    }
    if (ctx.idleBacklog === false) return emptyResult();
    // Place a few entries no section lists (bounded; cached vectors only), the same descent a new entry takes.
    try {
      const tree = readSections(roots);
      if (tree.length) {
        const moved = await placeUnplaced({ roots, sections: tree, loadEntryVectors: ctx.loadEntryVectors, writer: w, notify: ctx.notify });
        const domains = new Set(moved.map((m) => String(tree.find((s) => String(s.id) === m.to)?.domain ?? "")).filter(Boolean));
        for (const d of domains) await w.renderDomain(roots, d);
      }
    } catch (err) {
      ctx.notify?.(`sweep: placing unplaced entries failed (next tick retries): ${cleanError(err)}`);
    }
    // Strip the legacy section: line once every entry is listed (bounded chunk, backed up, verified).
    try {
      await stripSectionLines({ roots, writer: { patchEntry: (r, d, id, c) => (w.patchMaintenance ?? w.patchEntry).call(w, r, d, id, c) }, notify: ctx.notify });
    } catch (err) {
      ctx.notify?.(`sweep: section: line strip failed (next tick retries): ${cleanError(err)}`);
    }
    const r = await backlog();
    if (r.splitDomain) {
      try {
        await w.renderDomain(roots, r.splitDomain);
      } catch (err) {
        ctx.notify?.(`sweep: backlog render/commit failed (next tick or reorg re-renders): ${cleanError(err)}`);
      }
      return { ...emptyResult(), touchedDomains: [r.splitDomain] };
    }
    return emptyResult();
  };

  // One contribution per run, oldest first. The timer fires every minute, so the
  // next one is picked up within a minute. An empty inbox returns here: no
  // embedder, no ledger read, no LLM call, no writes, no log line.
  // A commit intent left by a crash between "entry live" and "ledger appended" is finished (or dropped) first.
  // If this replay's append throws, the intent is kept and the error propagates: the tick is BLOCKED (nothing is drained or routed)
  // until the ledger append works again, because routing on with an unrecorded live entry is what makes a twin entry.
  // Placements the tick records are applied to the in-memory tree as entryIds (flushPlaced), which the tick's one sections write persists.
  const placedPending: KbEvent[] = [];
  const ownMoves = new Map<string, string>(); // re-placements of existing entries this tick made in memory only: applied on top of the file's membership at the final write (new entries are listed at their commit)
  const append = async (events: KbEvent[]) => {
    await w.appendLedger(roots, events);
    for (const e of events) if (e.t === "entry_placed") placedPending.push(e);
  };
  try {
    // The first replay runs before the tree is loaded and may end the tick early: its placements are written to _sections.json now.
    await replayIntent(roots, {
      append: async (e) => {
        await append(e);
        const placed = placedPending.splice(0);
        const tree = placed.length ? readSections(roots) : [];
        const moves = placed.flatMap((e) => (e.t === "entry_placed" ? [{ id: e.entryId, to: e.sectionId }] : []));
        if (tree.length) {
          // the entry's section: line landed before this append, so the same self-heal as the tick start applies: re-derive from the lines for the domains placed into
          ensureEntryIds(roots, tree);
          const into = new Set(placed.flatMap((e) => (e.t === "entry_placed" ? [String(tree.find((s) => String(s.id) === e.sectionId)?.domain ?? "")] : [])).filter(Boolean));
          // merged locked write: reconciles the placed-into domains and takes every other domain's entryIds from the file as it is now,
          // so a commit landing since the read above survives
          await w.writeSectionsMerged(roots, tree, into, moves);
        }
      },
      notify: ctx.notify,
    });
  } catch (err) {
    ctx.notify?.(`sweep: BLOCKED: could not replay the pending commit intent (pending-commit.json is kept; the next tick retries): ${cleanError(err)}`);
    throw err;
  }
  const pending = drainInbox(roots, { lane }).sort((a, b) =>
    (a.submitted || "").localeCompare(b.submitted || "")
  );
  if (pending.length === 0) return idleBacklog();

  // An outage backoff is in force: skip the tick (the CLI path is a new process
  // each minute, so the state lives in KB_OPS).
  const waitMs = backoffRemainingMs(roots);
  if (waitMs > 0) {
    return { ...emptyResult(), remaining: pending.length, paused: `backing off, ${Math.ceil(waitMs / 1000)}s left` };
  }

  // Already-seen duplicates are retired right away, before the embedder and the
  // vectors load; the first unseen one is this run's contribution. The rest
  // wait for the next tick.
  const T = ctx.timings;
  const timed = <X>(step: string, fn: () => X): X => (T ? T.time(step, fn) : fn());
  // The sweep appends to its own copy: the tick's memoized ledger (ctx.readLog) is shared with the vector scan and must not see mid-sweep events.
  // The "ledger" step is timed here only (the tick's memo is not timed separately).
  const ledgerT0 = performance.now();
  const log = (ctx.readLog ? await ctx.readLog() : await readLedgerAsync(roots)).slice();
  T?.add("ledger", performance.now() - ledgerT0);
  const seen = seenHashes(log);
  for (const dup of pending.filter((c) => seen.has(c.contentHash))) await w.markProcessed(dup);
  const unseen = pending.filter((c) => !seen.has(c.contentHash));
  if (unseen.length === 0) return idleBacklog();

  const embedder = ctx.getEmbedder?.() ?? createEmbedder(roots);
  let reg = foldRegistry(log); // deterministic identity: (wolf, den topic) -> entry
  // Ollama failing here is an outage, not a bad item: back off instead of throwing.
  let entryVectors: EntryVector[];
  try {
    entryVectors = await ctx.loadEntryVectors();
  } catch (err) {
    if (classifyError(err) !== "infra") throw err;
    const state = await noteInfraFailure(roots, err, ctx.alert);
    ctx.notify?.(`sweep: infrastructure error, backing off (${state.consecutive} in a row): ${cleanError(err)}`);
    return { ...emptyResult(), remaining: unseen.length, paused: state.reason };
  }
  // Section tree, folded from the ledger / _sections.json.
  let sections: Section[] = timed("sections", () => readSections(roots));
  // Self-heal at tick start: a previous tick that died after placing (before its tree write), a rollback to a writer that ignored entryIds
  // and a file from before flat entries all leave entryIds off the section lines. One stat-cached scan of every domain in the tree.
  const healed = timed("membership", () => reconcileEntryIds(roots, sections, sections.map((s) => String(s.domain))));
  if (healed > 0) ctx.notify?.(`sweep: entryIds disagreed with the section lines in ${healed} section(s); re-derived from the entries`);
  const flushPlaced = () => { applyPlacedEvents(sections, placedPending.splice(0)); };

  const batch: KbEvent[] = [];
  const result = emptyResult();

  const declared = ctx.declared !== undefined ? ctx.declared : readDeclaredDomains(roots);
  ctx.notify?.(`sweep: domain gate source: ${ctx.declared !== undefined ? `the host's declared set (${ctx.declared ? `${ctx.declared.size} domains` : "unconstrained"})` : describeGateSource(roots)}`);
  const touchedDomains = new Set<string>();
  const landings: Array<{ domain: string; sectionId: string; vector: EntryVector }> = []; // where this tick's entries landed
  const placedLeaves = new Map<string, Set<string>>(); // domain → sections entries were committed into this run (ancestor repair)

  // ── RELATION RESOLVER (first-cut) ──────────────────────────────────────────
  // Drops all proposed relation hints (returns null) → relations[] starts empty.
  // The soft overlay (embedding see_also + resolved LLM edges) is added in a
  // follow-up; dropping is safe (never invents an id). See §Phase 3b.
  const resolve: RelationResolver = () => null;

  const contributions = unseen.slice(0, 1);
  // Set once the entry is live and its ledger events are written.
  let committed = false;
  result.remaining = unseen.length - contributions.length;
  const emit = (e: SweepEvent) => {
    try {
      ctx.onEvent?.(e);
    } catch {
      /* a bad subscriber never breaks the sweep */
    }
  };
  emit({ type: "started", pending: unseen.length });
  // Item events go out after the persist step, so a subscriber that gets create / merge can read the entry (ledger,
  // registry and git commit are done by then).
  const itemEvents: SweepEvent[] = [];

  // The contribution gets the whole run budget. The merge target limit is a fixed 2x BODY_CAP (sweep-size.ts).
  const itemBudgetMs = budgetMs;
  const maxMergeTargetChars = maxMergeTargetCharsFor();
  const tune = { ...SWEEP, ...ctx.tuning } as SweepTuning;

  for (const c of contributions) {
    if (ctx.signal?.aborted) {
      ctx.notify?.("sweep: outer budget spent, stopping before the next item");
      break;
    }
    result.processed++;

    // One summary line per contribution: route, target size, LLM time, outcome.
    const itemStart = Date.now();
    let route = "?";
    let outcome = "?";
    let llmMs = 0;
    let itemEvent: { outcome: "create" | "merge" | "reject" | "parked"; entryId?: string; decision?: DecisionSummary } | undefined;
    // The routing record of this item (set once it exists), for the decision of a park after a mid-item failure.
    let itemRouting: RoutingRecord | undefined;
    // True once a ledger append carrying this item's decision went through (the create/merge batch, or a reject/unclassified
    // append). A later failure that parks the item (receipt or move threw) must not add a second, contradicting decision.
    let decided = false;
    // The decision already in the ledger for the item itself (not a split-out overflow): the live feed reports it, so it agrees
    // with the ledger even when a later failure parks the item.
    let committedDecision: DecisionSummary | undefined;
    // The events the live commit intent owns (set when it is written, cleared with it). `pend` is the part pushed to `batch` after the commit.
    let intentOwn: { events: KbEvent[]; pend: KbEvent[]; committed: boolean } | undefined;
    // Decision event for the paths that write no batch (reject, unclassified, parked). Best effort: the item is already
    // handled (moved / parked), so a failing append must not turn it into an item error.
    const recordDecision = async (d: DecisionSummary) => {
      try {
        const e = ev.decision({ from: c.from, denTopicId: c.denTopicId, hash: c.contentHash, ...d });
        await w.appendLedger(roots, [e]);
        log.push(e);
        decided = true;
      } catch (err) {
        ctx.notify?.(`sweep: could not record the decision for ${c.from}/${c.denTopicId}: ${cleanError(err)}`);
      }
    };
    writeCurrent(roots, { from: c.from, denTopicId: c.denTopicId, startedAt: itemStart });
    const setRoute = (r: string) => {
      route = r;
      writeCurrent(roots, { from: c.from, denTopicId: c.denTopicId, startedAt: itemStart, route });
    };

    try {
      // Intake re-check (design 09 §5): the contributor's role is checked again when the curator takes the item. A role lost since submit
      // parks the item (kept in parked/, visible, never applied or dropped) with the reason.
      const refusal = c.submitter === "operator" ? undefined : ctx.contributeGate?.(c); // an operator is the owner: never gated
      if (refusal) throw Object.assign(new Error(refusal), { parkNow: true, parkReason: refusal });
      await withBudget(itemBudgetMs, async (signal) => {
      // Every LLM call for this contribution is cancelled when its budget ends.
      const itemEngine: Engine = {
        ...engine,
        call: async (step, schema, opts) => {
          const t = Date.now();
          try {
            const out = await engine.call(step, schema, { ...opts, signal: ctx.signal ? AbortSignal.any([signal, ctx.signal]) : signal });
            // An engine that ignored the abort must not let the item commit after the outer budget ended.
            ctx.signal?.throwIfAborted();
            return out;
          } finally {
            llmMs += Date.now() - t;
          }
        },
      };
      const oracles = createOracles(itemEngine);
      // No domain: park as unclassified rather than guess one.
      if (!c.domainHint) {
        throw Object.assign(new Error("unclassified: contribution has no domain"), {
          parkNow: true,
          parkReason: "unclassified: no domain",
        });
      }
      // May change to the aliased entry's own domain (see below).
      let domain = c.domainHint;
      // How this contribution was routed; written to its receipt.
      const routing: RoutingRecord = { route: "new", candidates: [] };
      itemRouting = routing;

      // Declared-domain gate — never commit into an unmirrored, unreviewed domain.
      if (!isDeclared(declared, domain)) {
        await w.quarantine(roots, c, domain);
        await w.writeReceipt(roots, c.from, c, "unclassified", `pending domain: ${domain}`);
        await w.markProcessed(c);
        await recordDecision({ outcome: "unclassified", reason: `pending domain: ${domain}` });
        result.unclassified++;
        outcome = `unclassified (domain ${domain})`;
        return;
      }

      // Route, produce and commit ONE contribution (the item itself, or the
      // second subject split out of it). Null: rejected by archive-safety.
      const place = async (c: ParsedContribution, domain0: string, routing: RoutingRecord, overflowOk: boolean, exclude?: string) => {
      let domain = domain0;
      // ── EMBED ───────────────────────────────────────────────────────────
      const title = contributionTitle(c);
      const embedText = embedInput({ title, summary: c.summary, role: "query" });
      const vec = await embedder.embed(embedText, contentHash(embedText));

      // ── IDENTITY (deterministic registry) ───────────────────────────────
      // A re-promote of a known den topic UPDATES its entry (never duplicates).
      // 0) an anchored contribution: by its key; 1) exact alias match (wolf, den topic) from the registry; 2) otherwise
      // the nearest entries by title+summary similarity, with an LLM subject
      // check when the score is uncertain (seeds the alias on commit).
      let targetId: string | undefined;
      // An alias is an explicit routing decision: the entry is looked up in ITS
      // OWN domain, even when the contribution's domain hint differs.
      const aliasLookup = lookupAlias(roots, log, reg, c, domain, routing, ctx.notify);
      const { aliasedFrom, aliasMissing } = aliasLookup;
      const claim = aliasClaim(reg, c); // once per item: the skip and the updateInPlace flag both read it
      domain = aliasLookup.domain;
      // A decision another entry supersedes is history: contributions go to the
      // newest decision in the chain, never to the old one.
      const superseded = supersededIds(roots, domain);
      const head = (id: string): string => {
        for (let i = 0; i < 10 && superseded.has(id); i++) id = superseded.get(id)!;
        return id;
      };
      // Anchored entries are found by their key and kept out of every other
      // contribution's candidates (they share vocabulary with their subjects by
      // construction, so similarity cannot tell them apart).
      const anchors = anchorIndex(roots, domain);
      if (c.anchor) {
        // ANCHORED: by key only, never by alias, similarity or the subject check.
        const held = anchors.byKey.get(c.anchor);
        routing.route = "anchor";
        if (held) {
          targetId = held;
          ctx.notify?.(`sweep: ${c.from}/${c.denTopicId} → ${held} (anchor ${c.anchor})`);
        } else {
          // Old initiative hub: the entry kb-<domain>-<id> the old graduation made
          // for work-<domain>-<id> is adopted, anchored and merged into.
          const hub = oldHubFor(c.anchor, domain);
          const md = hub ? readEntryMarkdown(roots, domain, hub) : null;
          if (hub && md && !anchorOf(md)) {
            targetId = hub;
            ctx.notify?.(`sweep: ${c.from}/${c.denTopicId} → ${hub} (old hub adopted, anchor ${c.anchor})`);
          } else {
            ctx.notify?.(`sweep: ${c.from}/${c.denTopicId} → new entry (anchor ${c.anchor})`);
          }
        }
      } else {
        // An update names its entries (from the receipt): the first one that is live takes the diff.
        const named = c.change === "update" ? c.targets?.map(head).find((id) => readEntryMarkdown(roots, domain, id)) : undefined;
        if (c.change === "update" && !named) {
          // Every target is deleted or renamed with no live successor. The body is a diff: never route it to alias/create/merge,
          // or the model builds an entry from diff fragments. The receipt is a reject (not an absorb), so the client sends the whole body next time.
          const reason = `update_target_gone: ${(c.targets ?? []).join(",") || "no targets"}`;
          await w.writeReceipt(roots, c.from, c, "reject", reason);
          await w.markProcessed(c);
          result.rejected++;
          const decision: DecisionSummary = { outcome: "reject", reason, routing: routingSummary(routing) };
          await recordDecision(decision);
          itemEvent = { outcome: "reject", decision };
          outcome = "rejected (update target gone)";
          return null;
        }
        if (named) {
          targetId = named;
          routing.route = "alias";
          ctx.notify?.(`sweep: ${c.from}/${c.denTopicId} → ${named} (update diff)`);
        } else if (aliasedFrom || aliasMissing) {
          targetId = applyAliasRoute(aliasLookup, c, routing, head, ctx.notify) ?? targetId;
          if (targetId && routing.route === "alias" && claim === "skip") {
            const reason = "no-new-claim";
            ctx.notify?.(`sweep: ${c.from}/${c.denTopicId} → ${targetId} already holds this claim, skipped (${reason})`);
            await w.writeReceipt(roots, c.from, c, "reject", reason);
            await w.markProcessed(c);
            result.rejected++;
            const decision: DecisionSummary = { outcome: "reject", reason, routing: routingSummary(routing) };
            await recordDecision(decision);
            itemEvent = { outcome: "reject", decision };
            outcome = "skipped (no new claim)";
            return null;
          }
        }
      }
      // The size limit also keeps an oversized entry out of the candidates:
      // the merge rewrites the whole entry.
      const sizeLimit = tune.mergeSizeLimit ?? mergeSizeLimit(maxMergeTargetChars);
      if (!targetId && !c.anchor) {
        const ranked: Array<{ id: string; score: number; title: string; summary: string }> = [];
        for (const e of entryVectors) {
          if (e.domain !== domain) continue;
          if (superseded.has(e.entryId)) continue;
          if (anchors.ids.has(e.entryId)) continue;
          if (e.entryId === exclude) continue; // a split never routes back into the entry it came from
          const md = readEntryMarkdown(roots, domain, e.entryId);
          if (!md || md.length > sizeLimit) continue;
          const f = parseFrontmatter(md).fields;
          ranked.push({
            id: e.entryId,
            score: cosine(vec, e.vector),
            title: String(f.title ?? e.entryId),
            summary: entrySummary(md),
          });
        }
        ranked.sort((x, y) => y.score - x.score);
        let top = ranked.slice(0, tune.mergeCandidates);
        routing.candidates = top.slice(0, 3).map((r) => ({ id: r.id, score: Number(r.score.toFixed(3)) }));
        // Distill's target hint is a strong prior: it leads the candidate list.
        // The subject check still decides (a hint is never a bypass).
        let hinted = false;
        if (c.target && !superseded.has(c.target) && !anchors.ids.has(c.target)) {
          const tmd = readEntryMarkdown(roots, domain, c.target);
          if (tmd) {
            const f = parseFrontmatter(tmd).fields;
            const tv = entryVectors.find((e) => e.domain === domain && e.entryId === c.target);
            const lead = { id: c.target, score: tv ? cosine(vec, tv.vector) : 0, title: String(f.title ?? c.target), summary: entrySummary(tmd) };
            top = [lead, ...top.filter((r) => r.id !== c.target)].slice(0, tune.mergeCandidates);
            routing.candidates = top.slice(0, 3).map((r) => ({ id: r.id, score: Number(r.score.toFixed(3)) }));
            routing.targetHint = c.target;
            hinted = true;
          } else {
            routing.targetHint = `${c.target} (not found)`;
          }
        }
        const band = hinted ? ({ kind: "ask" } as const) : mergeBand(top, tune);
        routing.band = hinted ? "ask (target hint)" : band.kind;
        const scores = top.map((r) => r.score.toFixed(3)).join("/");
        if (band.kind === "merge") {
          targetId = band.id;
          routing.route = "similarity";
          ctx.notify?.(`sweep: ${c.from}/${c.denTopicId} → ${band.id} by similarity (${scores})`);
        } else if (band.kind === "ask") {
          const pick = await oracles.matchSubject({ title, summary: c.summary }, top);
          routing.subject = { match: pick.match, valid: pick.valid, reason: pick.reason };
          if (!pick.valid) ctx.notify?.(`sweep: ${c.from}/${c.denTopicId} subject check unparseable, creating a new entry`);
          if (pick.match !== "new") {
            targetId = pick.match;
            routing.route = "similarity";
          }
          ctx.notify?.(`sweep: ${c.from}/${c.denTopicId} subject check (${scores}) → ${pick.match}${pick.reason ? ` (${pick.reason})` : ""}`);
          // Near miss: the title+summary check said "new" but the nearest entry
          // scored high (or distill named it). One more look with both FULL
          // texts; only "different" creates.
          const near = top[0];
          if (!targetId && near && (hinted || near.score >= tune.nearMissScore)) {
            const nmd = readEntryMarkdown(roots, domain, near.id);
            if (nmd) {
              const second = await oracles.confirmSubject({ title, summary: c.summary, body: c.body }, { id: near.id, markdown: nmd });
              routing.confirm = { candidate: near.id, score: Number(near.score.toFixed(3)), merge: second.merge, valid: second.valid, reason: second.reason };
              if (second.merge) {
                targetId = near.id;
                routing.route = "similarity";
              }
              ctx.notify?.(`sweep: ${c.from}/${c.denTopicId} near-miss check on ${near.id} (${near.score.toFixed(3)}) → ${second.merge ? "merge" : "different"}${second.reason ? ` (${second.reason})` : ""}`);
            }
          }
        }
      }

      // ── SIZE GUARD ──────────────────────────────────────────────────────
      // Never merge into an oversized entry: the merge rewrites the whole
      // entry. Create a new one instead; its alias is re-pointed on commit.
      // (Similarity candidates were already filtered by size above; this
      // catches an alias match.)
      // (A verbatim anchored entry is replaced whole, not merged: no guard.)
      if (targetId && !exemptFromSizeGuard(c)) {
        const size = readEntryMarkdown(roots, domain, targetId)?.length ?? 0;
        if (size > sizeLimit) {
          ctx.notify?.(`sweep: ${c.from}/${c.denTopicId} → new entry (target ${targetId} is ${size} chars, budget allows ${sizeLimit})`);
          routing.warning = `target ${targetId} is ${size} chars, over the ${sizeLimit} merge limit`;
          routing.route = "new";
          targetId = undefined;
        }
      }

      // ── ARCHIVE-SAFETY ──────────────────────────────────────────────────
      // An ARCHIVED contribution (e.g. a historical crawl) must never supersede
      // a NEWER LIVE entry: back-filled history cannot overwrite current truth.
      // Skip it (receipt + processed), leaving the live entry intact.
      if (targetId && c.currency === "archived" && c.sourceUpdated) {
        const md = readEntryMarkdown(roots, domain, targetId);
        const ef = md ? parseFrontmatter(md).fields : null;
        const existingLive = ef ? String(ef.currency ?? "live") !== "archived" : false;
        const existingUpdated = ef ? String(ef.updated ?? "") : "";
        if (existingLive && existingUpdated && c.sourceUpdated < existingUpdated) {
          await w.writeReceipt(
            roots, c.from, c, "reject",
            `archived-older-than-live: ${c.sourceUpdated} < ${existingUpdated}`
          );
          await w.markProcessed(c);
          result.rejected++;
          const decision: DecisionSummary = { outcome: "reject", reason: `archived-older-than-live: ${c.sourceUpdated} < ${existingUpdated}`, routing: routingSummary(routing) };
          await recordDecision(decision);
          itemEvent = { outcome: "reject", decision };
          outcome = "rejected (archived, older than live entry)";
          return null;
        }
      }

      let sectionId: SectionId | undefined;
      let placement: Placement | undefined;

      // Updating a known entry → keep its existing section (identity stable).
      if (targetId) {
        const md = readEntryMarkdown(roots, domain, targetId);
        const sec = md ? (sectionIndexOf(sections).get(targetId) ?? membershipOf(roots, domain).map.get(targetId) ?? "") : "";
        try {
          sectionId = SectionId.parse(sec);
          placement = { basis: "routed", fit: 1 };
        } catch {
          // Unplaced (listed nowhere, no line): still the merge target, identity stays; the descent below gives it a section.
        }
      }

      // A grouped entry (a standing feature's) sits in its holder's section.
      if (!sectionId && c.group) {
        const holder = anchors.byKey.get(c.group);
        const hmd = holder ? readEntryMarkdown(roots, domain, holder) : null;
        try {
          if (hmd) {
            sectionId = SectionId.parse(sectionIndexOf(sections).get(holder!) ?? membershipOf(roots, domain).map.get(holder!) ?? "");
            placement = { basis: "routed", fit: 1 };
          }
        } catch {
          sectionId = undefined; // the holder has no usable section: normal descent
        }
      }

      // The section of the entry a `~split-` contribution was cut from (alias of the base topic), if it has one.
      const splitParentSection = (sc: ParsedContribution): SectionId | undefined => {
        const at = sc.denTopicId.search(/~split-\d+-/); // numbered: an oversize cut, not a second-subject overflow
        if (at < 0) return undefined;
        const base = sc.denTopicId.slice(0, at);
        for (const topic of reg.values()) {
          if (!topic.aliases.some((a) => a.wolf === sc.from && a.denTopicId === base)) continue;
          for (const id of topic.entries) {
            const md = readEntryMarkdown(roots, domain, id);
            const sec = md ? (sectionIndexOf(sections).get(id) ?? membershipOf(roots, domain).map.get(id) ?? "") : "";
            if (sec && sections.some((s) => String(s.id) === sec)) return SectionId.parse(sec);
          }
        }
        return undefined;
      };

      // A new entry is placed by deterministic tree descent.
      if (!sectionId) {
        // Build section members map for placeEntry (grouped entries follow their
        // holder and take no part in similarity placement)
        const sectionMembers = new Map<string, EWV[]>();
        const listedIn = sectionIndexOf(sections);
        const onDisk = membershipOf(roots, domain).map; // listed, else a legacy section: line; one pass
        for (const ev of entryVectors) {
          if (ev.domain !== domain) continue;
          if (anchors.grouped.has(ev.entryId)) continue;
          // Find which section this entry is in by checking frontmatter
          const entrySec = listedIn.get(ev.entryId) ?? onDisk.get(ev.entryId) ?? "";
          if (entrySec) {
            if (!sectionMembers.has(entrySec)) sectionMembers.set(entrySec, []);
            sectionMembers.get(entrySec)!.push({ entryId: ev.entryId, sectionId: entrySec as SectionId, vector: ev.vector });
          }
        }
        const domainCentroid = computeCentroid(entryVectors.filter((e) => e.domain === domain && !anchors.grouped.has(e.entryId)).map((e) => e.vector));
        // placeEntry descends from the roots of its first section's domain, so it
        // must only see this domain's tree (it once routed entries from one domain into
        // another domain's sections).
        const domainSections = sections.filter((s) => s.domain === domain);
        const decision = placeEntry(vec, {}, domainSections, domainCentroid, sectionMembers);
        if (decision.sectionId !== "_unplaced") {
          sectionId = decision.sectionId as SectionId;
          placement = { basis: "routed", fit: clampFit(decision.fit) };
        } else if ((sectionId = splitParentSection(c))) {
          // A `~split-` piece of an entry stays in the entry's own section: a split never opens a new (top-level) section.
          placement = { basis: "routed", fit: clampFit(decision.fit) };
        } else {
          // ── CLASSIFY FALLBACK (LLM section-pick, confined) ──────────────
          const candidates = sections
            .filter((s) => s.domain === domain)
            .map((s) => ({ sectionId: s.id, title: s.title, summary: s.summary }));
          const pick = await oracles.classifyToSection(c.body, candidates);
          // A cluster summary that is only a status word ("Delivered") must not open a top-level section: fall back to the closest
          // existing section of the domain (it only opens one when the domain has none).
          const generic = isGenericSectionLabel(c.summary || "") || hasGenericSplitSuffix(c.denTopicId);
          const nearest = generic && pick.section === "NEW"
            ? domainSectionsByFit(sections, domain, vec)[0]
            : undefined;
          if (pick.section !== "NEW" && sections.some((s) => s.id === pick.section)) {
            sectionId = SectionId.parse(pick.section);
            placement = { basis: "routed", fit: clampFit(decision.fit) };
          } else if (nearest) {
            sectionId = nearest.id;
            placement = { basis: "routed", fit: clampFit(decision.fit) };
          } else {
            // NEW → singleton section under the domain (reorganized later).
            sectionId = mkSectionId(domain);
            const nowIso = IsoDate.parse(now().slice(0, 10));
            const slug =
              (generic ? "" : c.summary || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) ||
              "section";
            const newSection: Section = {
              id: sectionId,
              domain: DomainId.parse(domain),
              parent: null,
              depth: 0,
              label: Slug.parse(slug),
              title: (generic ? "" : c.summary.slice(0, 80)) || "New section",
              centroid: vec,
              memberCount: 0,
              childIds: [],
              entryIds: [], // a section with no list is skipped by placeEntryIds
              summary: (generic ? "" : c.summary) || "(pending summary)",
              summaryHash: "",
              dirty: true, memberCountAtLastLabel: 0,
              created: nowIso,
              updated: nowIso,
            };
            sections = [...sections, newSection];
            batch.push(
              ev.sectionCreated({ sectionId, domain, parent: null, label: String(newSection.label) })
            );
            placement = { basis: "crystallized", fit: clampFit(decision.fit) };
          }
        }
      }

      if (!sectionId || !placement) throw new Error("unrouted contribution");
      if (targetId) {
        const size = readEntryMarkdown(roots, domain, targetId)?.length ?? 0;
        setRoute(`merge into ${targetId} (${size} chars)`);
      } else {
        setRoute(`create entry in ${sectionId}`);
      }

      // ── PRODUCE (LLM → opinion only; code assembles) ────────────────────
      const existingMarkdown = targetId ? readEntryMarkdown(roots, domain, targetId) ?? undefined : undefined;
      // An update keeps the entry's original creation date.
      const existingCreated = existingMarkdown ? String(parseFrontmatter(existingMarkdown).fields.created ?? "") || undefined : undefined;

      const liveIds = liveEntryIds(roots);
      const produceInput: ProduceEntryInput = {
        contribution: c,
        domain,
        section: sectionId,
        placement,
        entryId: targetId,
        existingMarkdown,
        existingCreated,
        resolve,
        liveIds,
        resolveLinks: (links) => links.map((id) => liveSurvivor(log, liveIds, id)).filter((id): id is string => !!id),
        allowOverflow: overflowOk,
        updateInPlace: routing.route === "alias" && !!targetId && claim === "update-in-place",
      };
      // Verbatim: the anchored entry is the contribution as authored, no model call.
      const childId0 = historyChildIdOf(existingMarkdown);
      const verbatim: VerbatimResult | undefined = c.anchor && c.verbatim
        ? produceVerbatim({ ...produceInput, existingHistoryMarkdown: childId0 ? readEntryMarkdown(roots, domain, childId0) : null })
        : undefined;
      const { entry: produced, action, unchanged, supersedes, historyRestored, lint, overflow, deduped } = verbatim ?? await produceEntry(itemEngine, produceInput);
      const { historyChild, fullDetail } = verbatim ?? ({} as Partial<VerbatimResult>);
      let entry = withSourceProperties(produced, c.source, existingMarkdown);
      // Anchor History fold: the child is written first; if that fails the parent keeps its History (no dangling pointer).
      if (historyChild) {
        try {
          await append(writeHistoryChild(roots, { parentId: entry.id, domain, section: entry.section ?? "", placement: entry.placement, date: entry.updated, ...historyChild }));
        } catch (err) {
          entry = withDetail(entry, fullDetail ?? entry.detail, !existingMarkdown || !historyChildIdOf(existingMarkdown));
          ctx.notify?.(`sweep: ${c.from}/${c.denTopicId} → History fold of ${entry.id} not written, kept in place: ${cleanError(err)}`);
        }
      }
      if (lint?.retried) ctx.notify?.(`sweep: ${c.from}/${c.denTopicId} → produce retried for lint: ${lint.before.map((f) => f.code).join(",")}`);
      if (lint?.sizePass) ctx.notify?.(`sweep: ${c.from}/${c.denTopicId} → size pass on ${entry.id}`);
      const over = notifyKeptOversize(ctx.notify, c, entry.id, lint?.oversizeChars, entry.detail);
      if (over.parts.length) { entry = withDetail(entry, over.keep); for (const part of over.parts) requeueOverflow(roots, part, lane); }
      if (lint?.after.length) ctx.notify?.(`sweep: ${c.from}/${c.denTopicId} → ${entry.id} kept with lint findings: ${lint.after.map((f) => f.code).join(",")}`);
      if (lint?.strippedLinks?.length) ctx.notify?.(`sweep: ${c.from}/${c.denTopicId} → stripped ${lint.strippedLinks.length} link(s) to no entry from ${entry.id}: ${lint.strippedLinks.join(", ")}`);
      if (deduped?.length) ctx.notify?.(`sweep: ${c.from}/${c.denTopicId} → collapsed ${deduped.length} duplicate paragraph/line(s) in ${entry.id}`);
      if (overflow) ctx.notify?.(`sweep: ${c.from}/${c.denTopicId} → ${entry.id} covers two subjects: "${overflow.title}" is split out`);
      if (historyRestored?.length) ctx.notify?.(`sweep: ${c.from}/${c.denTopicId} → restored ${historyRestored.length} History line(s) the model dropped from ${entry.id}`);

      const pend: KbEvent[] = [];
      pend.push(ev.contribution({
        from: c.from,
        denTopicId: c.denTopicId,
        hash: c.contentHash,
        prevHash: c.prevHash,
        domainHint: domain,
      }));
      // The decision lands in the same ledger append as the contribution event.
      const decision: DecisionSummary = {
        outcome: unchanged ? "unchanged" : action === "create" ? "create" : "merge",
        entryId: entry.id,
        routing: routingSummary(routing, entry.id),
      };
      pend.push(ev.decision({ from: c.from, denTopicId: c.denTopicId, hash: c.contentHash, ...decision }));
      if (!unchanged) {
        pend.push(ev.entryWritten(entry.id, entry.id, action));
        pend.push(ev.entryPlaced({
          entryId: entry.id,
          sectionId,
          basis: placement.basis,
          fit: placement.fit,
        }));
      }
      pend.push(ev.aliased(c.from, c.denTopicId, entry.id, c.contentHash, claimHashes(c.body)));
      // The intent (same events) goes to disk BEFORE the entry is live; replayed at the next tick if we crash before the append.
      const patched = unchanged && existingMarkdown && targetId && sourceDiffers(existingMarkdown, entry) ? patchSourceProperties(existingMarkdown, entry) : undefined;
      const expectText = !unchanged ? renderEntry(entry) : patched;
      writeIntent(roots, { hash: c.contentHash, entryId: entry.id, domain, events: [...batch, ...pend], written: intentWrittenCount(log, entry.id), ...(existingMarkdown !== undefined ? { prev: intentDigest(existingMarkdown) } : {}), ...(expectText !== undefined ? { expect: intentDigest(expectText) } : {}) });
      intentOwn = { events: [...batch, ...pend], pend, committed: false };

      // ── COMMIT (entry is live NOW) ──────────────────────────────────────
      // A decision the contribution agrees with is left exactly as it is.
      if (!unchanged) await w.commitEntry(roots, entry);
      else if (existingMarkdown && targetId && sourceDiffers(existingMarkdown, entry)) {
        // The text is left as it is; only the code-set source properties move.
        await w.patchEntry(roots, domain, targetId, patchSourceProperties(existingMarkdown, entry));
      }
      committed = true;
      if (supersedes) ctx.notify?.(`sweep: ${c.from}/${c.denTopicId} supersedes decision ${supersedes} → new decision ${entry.id}`);

      if (intentOwn) intentOwn.committed = true;
      batch.push(...pend);
      // Registry: record (wolf, den topic) -> entry so later re-promotes resolve
      // by alias and update in place. Re-fold so later items in THIS batch see it.
      reg = foldRegistry([...log, ...batch]);

      // The entry is live: record it in the ledger BEFORE anything else, so a
      // crash can't leave a live entry with no ledger record.
      await append(batch);
      flushPlaced(); // later items of this tick see this entry listed in its section
      clearIntent(roots);
      intentOwn = undefined;
      decided = true;
      if (exclude === undefined) committedDecision = decision; // the main call; an overflow passes `exclude`
      log.push(...batch);
      batch.length = 0;
      touchedDomains.add(domain);
      landings.push({ domain, sectionId: String(sectionId), vector: { entryId: entry.id, canonicalId: entry.id, domain, vector: vec } as EntryVector });
      if (!unchanged) { const set = placedLeaves.get(domain) ?? new Set<string>(); set.add(String(entry.section)); placedLeaves.set(domain, set); }

      // The holder's Delivered list follows its group, whichever side was written last.
      if (!unchanged && (c.anchor || c.group)) {
        const holderKeys = new Set<string>();
        if (c.group) holderKeys.add(c.group);
        if (c.anchor) holderKeys.add(c.anchor);
        for (const key of holderKeys) {
          try {
            if (await w.syncDelivered(roots, domain, key)) ctx.notify?.(`sweep: ${c.from}/${c.denTopicId} → Delivered list of ${key} updated`);
          } catch (err) {
            ctx.notify?.(`sweep: could not sync the Delivered list of ${key}: ${cleanError(err)}`);
          }
        }
      }

      // Graduated work: note the entry on the work item (queued; never blocks).
      const workId = workIdOfTopic(c.denTopicId);
      if (workId && !unchanged) {
        try {
          queueWorkLink(roots, { workId, entryId: entry.id, action: action === "create" ? "created" : "updated" });
        } catch (err) {
          ctx.notify?.(`sweep: could not queue the work link for ${workId}: ${cleanError(err)}`);
        }
      }

      return { entry, action, domain, overflow, route: routing.route, decision };
      };

      const placed = await place(c, domain, routing, shouldRoutePlacement(c));
      if (!placed) return;
      const { entry, action } = placed;
      // A second subject the produce step split out: committed after the main
      // entry, then routed like a new contribution (one level, no recursion).
      if (placed.overflow) {
        const o = overflowContribution(c, placed.overflow, placed.domain);
        const oRouting: RoutingRecord = { route: "new", candidates: [] };
        try {
          const op = await place(o, placed.domain, oRouting, false, placed.entry.id);
          if (op) {
            oRouting.target = op.entry.id;
            routing.overflow = { title: placed.overflow.title, denTopicId: o.denTopicId, target: op.entry.id, action: op.action, route: oRouting.route, candidates: oRouting.candidates, band: oRouting.band, subject: oRouting.subject, confirm: oRouting.confirm };
            ctx.notify?.(`sweep: ${c.from}/${c.denTopicId} → split: "${placed.overflow.title}" ${op.action === "create" ? "created" : "merged into"} ${op.entry.id}`);
            if (op.action === "create") result.created++;
            else result.merged++;
          }
        } catch (err) {
          // The main entry is live and the contribution counts as seen: the
          // second subject must not be lost, so it is queued as its own item.
          // The overflow entry may be live with its events unrecorded: finish the intent; only a still-unrecorded overflow is requeued.
          const own = intentOwn;
          intentOwn = undefined;
          let recorded = false;
          let replayFailed = false;
          try {
            recorded = (await replayIntent(roots, { append: (e) => append(e), notify: ctx.notify })) === "recorded";
          } catch {
            replayFailed = true; // the intent stays; the next tick replays it
          }
          // Only the intent's own events leave `batch` (events pushed before the intent existed, e.g. section_created, stay for PERSIST
          // unless the intent has them: recorded, or kept for a later replay). Nothing else is dropped.
          if (own) {
            // A failed replay keeps the intent with ALL its events (pre-intent ones included), so none of them may stay in `batch` too.
            const drop = new Set<KbEvent>(recorded || replayFailed ? own.events : own.pend);
            for (let i = batch.length - 1; i >= 0; i--) if (drop.has(batch[i])) batch.splice(i, 1);
          }
          const alreadySeen = recorded || seenHashes(readLedger(roots)).has(o.contentHash); // the append went through and something later threw
          if (!alreadySeen) requeueOverflow(roots, o, lane);
          routing.overflow = { title: placed.overflow.title, denTopicId: o.denTopicId, route: alreadySeen ? "recorded" : "queued", error: cleanError(err) };
          ctx.notify?.(`sweep: ${c.from}/${c.denTopicId} → split "${placed.overflow.title}" ${alreadySeen ? "already recorded" : "queued for the next tick"}: ${cleanError(err)}`);
        }
      }

      routing.target = entry.id;
      routing.targets = [entry.id, ...(routing.overflow?.target ? [routing.overflow.target] : [])];
      await w.writeReceipt(roots, c.from, c, action, entry.id, routing, domain);
      await w.markProcessed(c);
      itemEvent = { outcome: action === "create" ? "create" : "merge", entryId: entry.id, decision: placed.decision };
      outcome = `${action === "create" ? "created" : "merged"} ${entry.id}`;
      if (action === "create") result.created++;
      else result.merged++;
      });
      clearAttempts(roots, c.contentHash);
      await noteSweepSuccess(roots, ctx.alert);
    } catch (err) {
      const reason = cleanError(err);
      result.processed--;
      if (ctx.signal?.aborted) {
        // The caller's outer budget ended mid-item: not the item's fault, so no attempt is counted and it stays queued.
        outcome = "aborted by the outer sweep budget, stays queued";
        break;
      }
      result.errors++;
      if (classifyError(err) === "infra") {
        // Not the item's fault: no attempt is counted, the item stays queued,
        // and the sweeper backs off until the outage clears.
        const state = await noteInfraFailure(roots, err, ctx.alert);
        result.paused = state.reason;
        outcome = `infrastructure error, backing off (${state.consecutive} in a row): ${reason}`;
        ctx.notify?.(`sweep: ${c.from}/${c.denTopicId} not counted, ${outcome}`);
        continue;
      }
      // A budget overrun is retried SWEEP.budgetRetries times (no attempt
      // counted), then parked; other item errors count toward maxAttempts.
      // Some item errors (truncated output, no domain) repeat on every retry:
      // park those at once.
      const parkNow = shouldParkNow(err);
      const overrun = err instanceof BudgetExceeded;
      const overruns = overrun ? recordOverrun(roots, c, reason) : 0;
      const attempts = overrun || parkNow ? 0 : recordFailure(roots, c, reason);
      if (parkNow || (overrun ? overruns > SWEEP.budgetRetries : attempts >= SWEEP.maxAttempts)) {
        // Unretryable, over budget twice, or out of attempts: park it.
        const why = parkNow
          ? String((err as { parkReason?: unknown }).parkReason ?? reason)
          : overrun ? `${reason} (${overruns} times)` : `failed ${attempts} times: ${reason}`;
        park(roots, c, why);
        outcome = `PARKED: ${why}`;
        const decision: DecisionSummary = { outcome: "parked", reason: why, ...(itemRouting ? { routing: routingSummary(itemRouting) } : {}) };
        if (!decided) await recordDecision(decision);
        itemEvent = { outcome: "parked", decision: decided && committedDecision ? committedDecision : decision };
        ctx.notify?.(`sweep: parked ${c.from}/${c.denTopicId} — ${why}`);
        await Promise.resolve(ctx.alert?.(`sweep: parked ${c.from}/${c.denTopicId} — ${why}`)).catch(() => {});
        result.parked.push({ from: c.from, denTopicId: c.denTopicId, reason: why });
      } else if (overrun) {
        outcome = `skipped, over budget (${overruns}/${SWEEP.budgetRetries + 1}), will retry: ${reason}`;
        ctx.notify?.(`sweep: skipped ${c.from}/${c.denTopicId} — ${outcome}`);
        result.failures.push({ from: c.from, denTopicId: c.denTopicId, reason });
      } else {
        outcome = `skipped, attempt ${attempts}/${SWEEP.maxAttempts}: ${reason}`;
        ctx.notify?.(`sweep: skipped ${c.from}/${c.denTopicId} (attempt ${attempts}/${SWEEP.maxAttempts}) — ${reason}`);
        result.failures.push({ from: c.from, denTopicId: c.denTopicId, reason });
      }
    } finally {
      clearCurrent(roots);
      if (itemEvent) itemEvents.push({ type: "item", from: c.from, denTopicId: c.denTopicId, ...itemEvent });
      const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
      ctx.notify?.(
        `item ${c.from}/${c.denTopicId}: ${route} · llm ${secs(llmMs)} · total ${secs(Date.now() - itemStart)} → ${outcome}`
      );
    }
  }

  // ── SPLIT: ONE judgement per tick, landing sections first, then the backlog (sweep-backlog.ts); never fails the sweep ──
  let splitDone = false;
  flushPlaced();
  if (!ctx.signal?.aborted) {
    const r = await backlog({
      sections, vectors: entryVectors, extra: landings.map((l) => l.vector),
      landings: landings.map((l) => ({ domain: l.domain, sectionId: l.sectionId })),
    });
    if (r.sections) sections = r.sections;
    if (r.splitDomain) { splitDone = true; touchedDomains.add(r.splitDomain); }
  }

  // ── RE-PLACEMENT (end of the placement phase): re-home misfit entries, bounded; never fails the sweep ──
  if (touchedDomains.size > 0 && !ctx.signal?.aborted) {
    try {
      for (const m of await replaceMisfits({ roots, sections, domains: [...touchedDomains], loadEntryVectors: ctx.loadEntryVectors, writer: w, notify: ctx.notify, dryRun: ctx.replaceDryRun !== false, ledger: log })) if (ctx.replaceDryRun === false) ownMoves.set(m.entryId, m.to);
    } catch (err) {
      ctx.notify?.(`sweep: re-placement failed (skipped): ${cleanError(err)}`);
    }
  }

  // ── ANCESTOR REPAIR: re-judge ancestors of the leaves that grew (LLM calls here, outside any writer queue; writes via the writer) ──
  // A tick whose landing/backlog split already changed the tree skips it: the judged baseline is not advanced, so the next tick that places entries judges against the new tree.
  if (placedLeaves.size > 0 && !splitDone && !ctx.signal?.aborted && ancestorRepairEnabled()) {
    const grouped = new Set<string>();
    for (const d of placedLeaves.keys()) for (const g of anchorIndex(roots, d).grouped) grouped.add(g);
    sections = await repairAncestorsAfterSweep({ roots, engine: ctx.engine, writer: w, sections, placed: placedLeaves, grouped, loadEntryVectors: ctx.loadEntryVectors, signal: ctx.signal, notify: ctx.notify });
  }

  result.touchedDomains = [...touchedDomains];

  // ── INDEX + DIGEST per touched domain ─────────────────────────────────────
  // The ledger already has this run's events; if rendering fails, the next tick
  // or a reorg re-renders, so log it and carry on to the registry and commit.
  try {
    const tw = performance.now();
    flushPlaced();
    if (touchedDomains.size > 0 && sections.length > 0) {
      // Membership is re-derived from the section lines of the touched domains, untouched domains take what is on disk now (a concurrent
      // single-entry write by kb-commits is not overwritten), and the write follows: all in ONE locked step of the writer (no await between).
      await w.writeSectionsMerged(roots, sections, touchedDomains, [...ownMoves].map(([id, to]) => ({ id, to })));
    } else if (healed > 0 && sections.length > 0) {
      // Nothing touched, but the tick-start reconcile healed entryIds in memory: persist it once so it is not recomputed every tick.
      await w.writeSectionsMerged(roots, sections, new Set(sections.map((s) => String(s.domain))), [...ownMoves].map(([id, to]) => ({ id, to })));
    }
    T?.add("writeSections", performance.now() - tw);
    const tr = performance.now();
    for (const domain of touchedDomains) await w.renderDomain(roots, domain);
    T?.add("render", performance.now() - tr);
  } catch (err) {
    ctx.notify?.(`sweep: index/digest rendering failed (ledger is written; next tick or reorg re-renders): ${cleanError(err)}`);
  }

  // ── PERSIST ────────────────────────────────────────────────────────────────
  try {
    if (batch.length > 0 || committed || splitDone) {
      const tc = performance.now();
      if (batch.length > 0) await append(batch);
      await w.renderRegistry(roots, foldRegistry([...log, ...batch]));
      T?.add("commit", performance.now() - tc);
    }
  } finally {
    for (const e of itemEvents) emit(e);
  }

  if (contributions.length > 0) ctx.notify?.(
    `sweep: ${result.processed} contributions → ${result.created}c ${result.merged}m` +
      (result.remaining > 0 ? ` · ${result.remaining} queued for next tick` : "")
  );
  return result;
}

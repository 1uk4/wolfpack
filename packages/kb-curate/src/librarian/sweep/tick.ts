/**
 * tick — one sweep tick, shared by both triggers: the harness timer (VPS
 * librarian wolves) and the kb CLI `sweep` (run every minute by launchd on a
 * local Mac). Each tick contributes at most one item.
 *
 * Order: backoff check, idle fast path (a directory listing, no engine, no
 * embedder, no cache or ledger read), sweep one item (duplicates are retired
 * first, before any vector loads), optional post-sweep reorg (off by default)
 * for the domains the item touched, then vector-cache upkeep. One engine and one embedder serve the
 * whole tick.
 */
import { performance } from "node:perf_hooks";
import { SWEEP, type Engine } from "@wolfpack/engine";
import { readDeclaredDomains } from "../produce/domains.js";
import { WORKSPACES_FILE } from "@wolfpack/kb-core/domain-registry";
import { rebuildJournalPresent } from "@wolfpack/kb-store/store";
import { tryRecoverAndRender, badJournalNote } from "../rebuild/rebuild-recover.js";
import type { KbRoots, KbEvent } from "@wolfpack/kb-store/shared";
import type { SweepWriter } from "./sweep-writer.js";
import { sweep, emptyResult, type SweepContext, type SweepEvent, type SweepResult, type SweepTuning } from "./sweep.js";
import { reorg, type ReorgResult } from "../reorg/reorg.js";
import { countPending } from "../intake.js";
import { readLedgerAsync, foldRegistry } from "@wolfpack/kb-store/store";
import { createEmbedder, buildEntryVectors, currentEntryHashesAsync, type CachedEmbedder } from "../state/embed.js";
import { backoffRemainingMs, classifyError, noteInfraFailure, type Alert } from "../state/backoff.js";
import { BudgetExceeded, SweepStuck } from "../state/park.js";
import { noteDrainProgress, flushDrain } from "../state/drain.js";
import { flushWorkLinks, hasPendingWorkLinks, httpNotePoster, type NotePoster } from "../produce/work-links.js";
import { withKbLock, KbLockBusy } from "@wolfpack/kb-store/store";
import { createTimings, TICK_STEPS } from "./timings.js";
import { runOverlapStep } from "./overlap-pass.js";
import { DEFAULT_RULES } from "../tree/tree-rules.js";
import { acquireLease, freshLeaseIn, wolfLeaseDirs } from "@wolfpack/kb-store/store";

/** Minimum pause (ms) after a tick, so queued HTTP requests get served before the next one starts. */
const DEFAULT_IDLE_GAP_MS = 25;
const idleGap = (ms = DEFAULT_IDLE_GAP_MS) => (ms > 0 ? new Promise<void>((r) => setTimeout(r, ms)) : Promise.resolve());

export interface SweepTickOptions {
  /** Optional: marks a tick or step as in flight and returns its end (the hub's stall attribution; kb does not depend on hubd). */
  track?: (label: string) => () => void;
  /** Pause after each tick, in ms (default 25; 0 disables). */
  idleGapMs?: number;
  roots: KbRoots;
  /** Builds the engine; called once per tick, and only when the inbox has work. */
  createEngine: () => Engine;
  /** Progress chatter (log lines, a status line). */
  notify?: (msg: string) => void;
  /** Messages for a human: sweep paused, recovered, an item parked, inbox drained. */
  alert?: Alert;
  /** Test seam: the run budget for the one item (default SWEEP.runBudgetMs). */
  budgetMs?: number;
  /** Test seam: the outer budget for the whole sweep (default SWEEP.runBudgetMs + 4 embed timeouts). */
  outerBudgetMs?: number;
  /** Test seam: how long an aborted sweep may keep running before a loud warning (default 60 s). */
  abortGraceMs?: number;
  /** Test seam: the warning repeats this often while the aborted sweep still runs (default 5 min). */
  abortRepeatMs?: number;
  /** Test seam: after the grace, how much longer the tick waits for the aborted sweep before it stops waiting and throws SweepStuck (default 5 min). */
  abortCapMs?: number;
  /** Called with true when the outer budget aborts the sweep and with false when that sweep finally settles (even after the tick gave up waiting). */
  onSweepStuck?: (stuck: boolean) => void;
  /** Where link-back notes for graduated work go (default: the Work API from WORK_ENDPOINT / WORK_TOKEN; none → they stay queued). */
  notePoster?: NotePoster | null;
  /** Intake role re-check (see SweepContext.contributeGate). */
  contributeGate?: SweepContext["contributeGate"];
  /** Structured sweep progress (see SweepContext.onEvent). */
  onEvent?: (event: SweepEvent) => void;
  /** Host hook for sections over the split threshold (see SweepContext.onSplitDue). */
  onSplitDue?: SweepContext["onSplitDue"];
  /** Test seam: the split threshold (direct entries) for the sweep's own splits; default the tree rules'. */
  splitAbove?: number;
  /** Re-placement of misfit entries: default true = dry run (log planned moves only); false writes them. */
  replaceDryRun?: boolean;
  /** Test seam: replaces the tick's embedder (default: the KB's cached embedder). */
  getEmbedder?: () => CachedEmbedder;
  /**
   * Run the full reorg on the touched domains after a committed item. Default
   * OFF: until incremental repair exists, a sweep only places the new entry
   * (top-down) and never reorganises the tree. WOLFPACK_KB_POST_SWEEP_REORG=1
   * turns it on when this option is unset.
   */
  postSweepReorg?: boolean;
  /** The lane under the ops root holding the contributions (default `inbox`; hubd's is `contributions`). */
  lane?: string;
  /**
   * Who holds the sweep lease for this tick (curator-lease.ts). "wolf" (default): this tick takes a wolf lease on both lanes and
   * skips while a hub lease is fresh. "none": the caller manages the lease (the hub curator holds the hub lease).
   */
  leaseOwner?: "wolf" | "none";
  /** Where the sweep's writes go (default: straight to disk; see sweep-writer.ts). Not used by the post-sweep reorg. */
  writer?: SweepWriter;
  /**
   * Opt in to the idle backlog step: with an empty (or all-duplicate) inbox the tick may split one due oversized section, which costs
   * LLM calls and writes the KB. Only the hub curator sets it. Wolf-side sweeps (harness timer, kb CLI) must not: a wolf would spend
   * tokens every minute and diverge from a hub-mirrored KB. Default false: an empty inbox is a stat-only idle tick.
   */
  idleBacklog?: boolean;
  /** Effective merge tuning for this tick (the hub KB settings); each absent value falls back to SWEEP. */
  tuning?: Partial<SweepTuning>;
  /**
   * The declared domains the sweep may commit into (read once per tick). hubd passes its pack.yaml `workspaces`. Unset: the wolf's
   * <kbBase>/workspaces.json (readDeclaredDomains), with the fail-closed skip below.
   */
  declared?: () => ReadonlySet<string>;
}

function postSweepReorgEnabled(opts: SweepTickOptions): boolean {
  if (opts.postSweepReorg !== undefined) return opts.postSweepReorg;
  return process.env.WOLFPACK_KB_POST_SWEEP_REORG === "1";
}

export interface SweepTickResult {
  /** idle: nothing in the inbox. backoff: skipped, or an outage just began or
   *  continued (sweep.paused says why). ran: the sweep ran. */
  outcome: "idle" | "backoff" | "ran";
  sweep: SweepResult;
  /** Set when the post-sweep reorg ran. */
  reorg?: ReorgResult;
}

/**
 * Run one tick. An infrastructure error anywhere outside the item itself
 * (engine setup, the sweep's own plumbing) enters the shared backoff and comes
 * back as outcome "backoff"; any other error is thrown for the caller to report.
 */
export async function runSweepTick(opts: SweepTickOptions): Promise<SweepTickResult> {
  // A wolf-side sweep (harness timer, kb CLI) never runs with the hub's curator on the same KB: it skips the tick (like an idle
  // one) while a fresh hub lease exists, and holds a wolf lease while it runs. The hub curator passes leaseOwner "none" and
  // manages its own lease. NOT covered by the lease: reorg, rebuild, retire, split-fat and tryRecoverAndRender; they take only
  // the den-local KB lock and write the KB directly (they bypass hubd's commitKb), so never run them against a live hub KB.
  if ((opts.leaseOwner ?? "wolf") === "wolf") {
    const dirs = wolfLeaseDirs(opts.roots);
    const key = opts.roots.opsRoot;
    const skip = (why: string) => {
      if (lastSkip.get(key) !== why) opts.notify?.(`sweep: skipped, ${why}`); // tell once per change, not every tick
      lastSkip.set(key, why);
      return { outcome: "idle" as const, sweep: emptyResult() };
    };
    if (freshLeaseIn(dirs, "hub")) return skip("the hub curator holds the sweep lease");
    const lease = acquireLease(dirs, "wolf");
    if (!lease) return skip("another sweeper holds the sweep lease");
    lastSkip.delete(key);
    try {
      return await runSweepTickLeased(opts);
    } finally {
      lease.release();
    }
  }
  return runSweepTickLeased(opts);
}

/** Last skip reason per ops root (so the wolf-side skip notice is sent when the state changes, not every tick). */
const lastSkip = new Map<string, string>();

async function runSweepTickLeased(opts: SweepTickOptions): Promise<SweepTickResult> {
  const result = await runTick(opts);
  const bad = badJournalNote(opts.roots);
  if (bad && !result.sweep.journalBad) result.sweep = { ...result.sweep, journalBad: bad };
  await sendWorkLinks(opts);
  return result;
}

/** Post the queued work-item notes (best effort: an unreachable Work API leaves them queued). */
async function sendWorkLinks(opts: SweepTickOptions): Promise<void> {
  try {
    if (!hasPendingWorkLinks(opts.roots)) return;
    const post = opts.notePoster === undefined ? httpNotePoster() : opts.notePoster;
    if (!post) return;
    await withKbLock(opts.roots, () => flushWorkLinks(opts.roots, post, opts.notify));
  } catch (err) {
    if (!(err instanceof KbLockBusy)) opts.notify?.(`work links: ${err instanceof Error ? err.message : err}`);
  }
}

async function runTick(opts: SweepTickOptions): Promise<SweepTickResult> {
  const { roots } = opts;

  // Finish a rebuild that crashed after its journal, before anything else (the check is one stat; idempotent).
  // While a journal is present and recovery fails the run is SKIPPED (paused): placing entries into a half-committed
  // tree would make it worse. The tick is one attempt; the sweep is not called, so it cannot count a second one.
  if (rebuildJournalPresent(roots)) {
    try {
      const failed = await withKbLock(roots, async () => tryRecoverAndRender(roots, opts.notify).failed);
      // outcome "backoff" is used on purpose WITHOUT touching the backoff state (backoff.json): it is the existing "did no work, retry next
      // run" outcome; setting real backoff state would delay the retry by minutes and raise outage alerts for a local file problem.
      if (failed)
        return {
          outcome: "backoff",
          sweep: { ...emptyResult(), remaining: countPending(roots.opsRoot, { lane: opts.lane }).total, paused: failed, journalBad: badJournalNote(roots) },
        };
    } catch (err) {
      if (!(err instanceof KbLockBusy)) throw err;
    }
  }

  const waitMs = backoffRemainingMs(roots);
  if (waitMs > 0) {
    return { outcome: "backoff", sweep: { ...emptyResult(), paused: `backing off, ${Math.ceil(waitMs / 1000)}s left` } };
  }
  if (countPending(roots.opsRoot, { lane: opts.lane }).total === 0) {
    await flushDrain(roots, opts.alert);
    if (opts.idleBacklog !== true) return { outcome: "idle", sweep: emptyResult() };
    // Nothing queued: only the backlog step can run (one split of a due oversized section). A settled KB costs stat calls: the engine
    // and embedder are built only when a section is due, and nothing is logged or committed when nothing split.
    // Deliberately skipped here, unlike a working tick: the workspaces.json gate (nothing from the inbox is admitted, so there
    // is nothing to fail closed on) and noteDrainProgress (no item was drained). An idle split can make a pending rebuild plan stale
    // (its apply answers 409); accepted, because the sweep replaces rebuilds.
    // A kept verdict only writes keptDirectCount to _sections.json; that file lives outside the git-committed KB base (see
    // sweep-ancestors.ts), so there is nothing to commit and the tick returns idle. Only a split (entries and tree moved) is "ran".
    try {
      return await tick(opts, true);
    } catch (err) {
      return infraBackoff(opts, err);
    }
  }

  // Fail closed: a wolf without a usable <kbBase>/workspaces.json (KbSync has not reached the hub yet) skips this tick (logged,
  // retried next run). Nothing is committed or quarantined, so the inbox waits for the declared set instead of opening the gate.
  if (!opts.declared && readDeclaredDomains(roots) === null) {
    const why = `no declared workspaces: ${WORKSPACES_FILE} is missing or unreadable in ${roots.kbBase} (KbSync writes it after a sync with the hub)`;
    if (!warnedNoWorkspaces.has(roots.kbBase)) {
      warnedNoWorkspaces.add(roots.kbBase); // one line per process, not per tick; the paused reason still carries the detail
      opts.notify?.(`sweep disabled until ${WORKSPACES_FILE} exists (written by KB sync from the hub's /v1/workspaces)`);
    }
    return { outcome: "backoff", sweep: { ...emptyResult(), remaining: countPending(roots.opsRoot, { lane: opts.lane }).total, paused: why } };
  }

  try {
    const result = await tick(opts);
    // Tally this tick; once the inbox is really empty, send the one summary.
    noteDrainProgress(roots, result.sweep);
    if (!result.sweep.paused && countPending(roots.opsRoot, { lane: opts.lane }).total === 0) await flushDrain(roots, opts.alert);
    return result;
  } catch (err) {
    return infraBackoff(opts, err);
  }
}

/** kbBase dirs already told that the sweep waits for workspaces.json (once per process). */
const warnedNoWorkspaces = new Set<string>();

/** An infrastructure error enters the shared backoff and comes back as "backoff"; any other error is rethrown. */
async function infraBackoff(opts: SweepTickOptions, err: unknown): Promise<SweepTickResult> {
  if (classifyError(err) !== "infra") throw err;
  const state = await noteInfraFailure(opts.roots, err, opts.alert);
  opts.notify?.(`sweep: infrastructure error, backing off (${state.consecutive} in a row): ${err instanceof Error ? err.message : err}`);
  return { outcome: "backoff", sweep: { ...emptyResult(), paused: state.reason } };
}

const ABORT_GRACE_MS = 60_000;
const ABORT_REPEAT_MS = 5 * 60_000;
const ABORT_CAP_MS = 5 * 60_000;

interface AbortTiming {
  graceMs: number;
  repeatMs: number;
  capMs: number;
  warn: (m: string) => void;
  onStuck?: (stuck: boolean) => void;
}

/**
 * Run `run` under an outer budget. On expiry abort it and wait for it to really settle: warn after the grace and again every
 * `repeatMs` until it ends. If it is still alive `capMs` after the grace, stop waiting and reject with SweepStuck (the KB lock
 * stays the overlap guard). Otherwise reject with BudgetExceeded once it has ended.
 */
async function sweepWithin<T>(ms: number, t: AbortTiming, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const real = run(controller.signal);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<"expired">((r) => {
    timer = setTimeout(() => r("expired"), ms);
  });
  try {
    const first = await Promise.race([real, expired]);
    if (first !== "expired") return first;
  } finally {
    clearTimeout(timer);
  }
  const err = new BudgetExceeded(ms, "sweep");
  controller.abort(err);
  t.onStuck?.(true);
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  let alertTimer: ReturnType<typeof setInterval> | undefined;
  const warnStill = () => t.warn(`sweep: still running after its ${Math.round(ms / 1000)}s budget was aborted; no new sweep starts until it ends`);
  graceTimer = setTimeout(() => {
    warnStill();
    alertTimer = setInterval(warnStill, t.repeatMs);
    alertTimer.unref();
  }, t.graceMs);
  graceTimer.unref();
  // Observe the real sweep to the end: it clears the stuck marker and the alerts whenever it settles, even after the tick gave up waiting.
  const ended = real
    .then(
      () => undefined,
      (e) => {
        if (e !== err) t.warn(`sweep: the aborted sweep ended with an error: ${e instanceof Error ? e.message : String(e)}`); // the abort reason itself is expected
      },
    )
    .finally(() => {
      clearTimeout(graceTimer);
      clearInterval(alertTimer);
      t.onStuck?.(false);
    });
  let capTimer: ReturnType<typeof setTimeout> | undefined;
  const capped = new Promise<"cap">((r) => {
    capTimer = setTimeout(() => r("cap"), t.graceMs + t.capMs);
    capTimer.unref();
  });
  try {
    if ((await Promise.race([ended.then(() => "ended" as const), capped])) === "cap") throw new SweepStuck(ms, Math.round((t.graceMs + t.capMs) / 1000));
  } finally {
    clearTimeout(capTimer);
  }
  throw err;
}

/** An engine built on first use: the idle backlog step only needs one when a section is really due. */
function lazyEngine(create: () => Engine): Engine {
  let e: Engine | undefined;
  return new Proxy({} as Engine, {
    get: (_t, k) => {
      if (typeof k === "symbol" || k === "then" || k === "toJSON") return undefined;
      e ??= create();
      const v = Reflect.get(e, k);
      return typeof v === "function" ? v.bind(e) : v;
    },
  });
}

async function tick(opts: SweepTickOptions, idle = false): Promise<SweepTickResult> {
  const { roots, notify } = opts;
  const tickStartedAt = Date.now();
  const engine = idle ? lazyEngine(opts.createEngine) : opts.createEngine();
  const declared = opts.declared ? opts.declared() : readDeclaredDomains(roots);

  // Built on first use: a duplicate-only inbox never reads the vector cache.
  let embedder: CachedEmbedder | undefined;
  const getEmbedder = () => (embedder ??= opts.getEmbedder?.() ?? createEmbedder(roots));
  let liveEntries = 0;
  const timings = createTimings(opts.track);
  // The ledger is parsed once per tick; the sweep's duplicate check and the vectors share it (nothing appends before both ran).
  let ledgerMemo: Promise<KbEvent[]> | undefined;
  const readLog = () => (ledgerMemo ??= readLedgerAsync(roots));
  const loadEntryVectors = async () => {
    const reg = foldRegistry(await readLog());
    const vectors = await buildEntryVectors(roots, reg, getEmbedder(), undefined, timings);
    liveEntries = vectors.length;
    return vectors;
  };

  // Overlap report: after the tick's main work, one domain at most, only when its inputs changed or its counters are open, and only
  // while the tick's run budget lasts. Report only (no merge or move), no model call (cached vectors only); a failure never fails the tick.
  const overlapStep = async () => {
    const t0 = performance.now();
    const endTrack = opts.track?.("curator:overlap");
    try {
      const loadVectors = async () => buildEntryVectors(roots, foldRegistry(await readLog()), getEmbedder(), undefined, undefined, true);
      await runOverlapStep({ roots, loadVectors, deadlineAt: tickStartedAt + (opts.budgetMs ?? SWEEP.runBudgetMs), notify });
    } catch (err) {
      notify?.(`overlap: ${err instanceof Error ? err.message : err}`);
    } finally {
      endTrack?.();
      timings.add("overlap", performance.now() - t0);
    }
  };

  // Past the run budget plus slack the sweep is aborted (it stops at the next item boundary) and the tick waits for it to end.
  const swept = await sweepWithin(
    opts.outerBudgetMs ?? SWEEP.runBudgetMs + SWEEP.embedTimeoutMs * 4,
    {
      graceMs: opts.abortGraceMs ?? ABORT_GRACE_MS,
      repeatMs: opts.abortRepeatMs ?? ABORT_REPEAT_MS,
      capMs: opts.abortCapMs ?? ABORT_CAP_MS,
      warn: (m) => void opts.alert?.(m),
      onStuck: opts.onSweepStuck,
    },
    (signal) =>
      sweep({
        engine,
        roots,
        declared,
        loadEntryVectors,
        getEmbedder,
        notify,
        alert: opts.alert,
        budgetMs: opts.budgetMs,
        onEvent: opts.onEvent,
        ...(opts.contributeGate ? { contributeGate: opts.contributeGate } : {}),
        onSplitDue: opts.onSplitDue,
        idleBacklog: opts.idleBacklog === true,
        ...(opts.tuning ? { tuning: opts.tuning } : {}),
        ...(opts.splitAbove !== undefined ? { splitRules: { ...DEFAULT_RULES, splitAbove: opts.splitAbove } } : {}),
        replaceDryRun: opts.replaceDryRun,
        lane: opts.lane,
        writer: opts.writer,
        timings,
        readLog,
        signal,
      }),
  );

  // Idle (empty inbox): "ran" only when the backlog split something, so the host persists it; no reorg, compaction or timing line.
  // The overlap report step still runs (report only, one domain, no model call) so a quiet KB settles its hysteresis counters.
  if (idle) {
    await overlapStep();
    return { outcome: swept.touchedDomains.length > 0 ? "ran" : "idle", sweep: swept };
  }

  let reorged: ReorgResult | undefined;
  if (postSweepReorgEnabled(opts) && swept.created + swept.merged > 0) {
    try {
      notify?.("Running post-sweep reorg check...");
      reorged = await reorg({ engine, roots, embedder: getEmbedder(), domains: swept.touchedDomains, notify });
      if (reorged.splits > 0 || reorged.merges > 0 || reorged.crystallized > 0) {
        notify?.(`Reorg: ${reorged.splits} splits, ${reorged.merges} merges, ${reorged.crystallized} crystallized`);
      }
    } catch (err) {
      notify?.(`Post-sweep reorg failed: ${err instanceof Error ? err.message : err}`);
    }
  }

  // Cache upkeep: after a reorg (entries were rewritten) or once the file
  // holds far more vectors than there are entries.
  if (embedder && swept.remaining === 0 && (reorged || embedder.shouldCompact(liveEntries))) {
    try {
      const live = embedder;
      const tHashes = performance.now();
      const keep = await currentEntryHashesAsync(roots).finally(() => timings.add("compact-hashes", performance.now() - tHashes));
      const tCompact = performance.now();
      const dropped = await Promise.resolve(live.compact(keep)).finally(() => timings.add("compact", performance.now() - tCompact));
      if (dropped > 0) notify?.(`Vector cache compacted: dropped ${dropped} stale vector(s)`);
    } catch (err) {
      notify?.(`Vector cache compaction failed: ${err instanceof Error ? err.message : err}`);
    }
  }

  // A queued item means more ticks follow: the report only needs to settle once the queue is empty.
  if (swept.remaining === 0) await overlapStep();
  notify?.(timings.line(TICK_STEPS));
  await idleGap(opts.idleGapMs);
  return { outcome: "ran", sweep: swept, reorg: reorged };
}

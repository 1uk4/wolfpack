/**
 * The hub curator: the KB sweep (packages/kb runSweepTick) run inside hubd on the hub's contributions lane.
 *
 *   lane      <dataDir>/kb/ops/contributions/<wolf>/*.md (what link contributions land in), receipts to <dataDir>/kb/ops/receipts
 *             (link-contributions relays them back to the wolf), handled files to _processed/.
 *   writes    through a SweepWriter (kb/librarian/sweep/sweep-writer.ts): entries, _registry.md, _digest.json and INDEX.md go through
 *             `commitKb` (actor system: validation, the writer queue, the journal, entry_written, kb.changed); the other KB
 *             files (ledger events, _sections.json, entry versions, Delivered-list rewrites) are written inside `kb.exclusive`,
 *             the same writer queue. The queue is held only around each write, never during an engine or embedding call.
 *   events    sweep_started / sweep_progress / sweep_item / sweep_finished on the hub event bus; started and finished are always paired.
 *   lease     `<inboxRoot>/.sweep-lease` (kb/librarian/curator-lease.ts): the hub holds it while the curator is on; a fresh wolf
 *             lease refuses start and skips a tick; wolf-side sweeps skip while the hub lease is fresh.
 *   crash window  sweep.ts writes `<kb/ops>/pending-commit.json` (kb/librarian/intent.ts: hash, entry, the exact events) BEFORE it commits an
 *             entry and clears it after the ledger append. A crash or restart in between leaves the file; the next tick replays it
 *             under the sweep lease before it drains the lane (append the events only if the hash is unseen and the entry file is
 *             live as written; the entry_written commitKb already logged is not doubled). The file is in kb/ops, outside export.
 *   rebuild   a section rebuild runs as a hub command (kb-rebuild.ts): it applies a previewed plan file inside `kb.exclusive` with
 *             this curator paused (`pause()`), so it never races a tick. reorg / retire / split-fat and tryRecoverAndRender are
 *             NOT under the sweep lease and write the KB directly, bypassing commitKb: do not run them against a live hub KB.
 *   flag      off unless `enabled`. No decision logic lives here: sweep.ts decides, this file only writes and reports.
 */
import { runId as newRunId } from "@wolfpack/kb-store/shared";
import { stallTracker } from "../activity/stall-tracker.js";
import { HubError } from "../../server/errors.js";
import { createSyncFilePort, type SyncFilePort } from "../../ports/sync-files.js";
import { join, basename, dirname } from "node:path";
import { loadModelTable, warmFor, type Engine } from "@wolfpack/engine";
import { loadPlugins } from "@wolfpack/engine/plugins";
import {
  acquireLease,
  appendLedger,
  createEmbedder,
  createLibrarianEngine,
  defaultSweepWriter,
  resolveEmbedConfig,
  isNomicModel,
  membershipReport,
  freshLeaseIn,
  renderDomainDigest,
  renderDomainIndex,
  renderEntry,
  renderRegistry,
  runSweepTick,
  snapshotIfChanged,
  syncDelivered,
  wolfLeaseDirs,
  recordEntryMoves,
  writeSections,
  writeSectionsMerged,
  writeDomainMerged,
  type CachedEmbedder,
  type LeaseHandle,
  type SweepEvent,
  type SweepWriter,
} from "@wolfpack/kb-curate/librarian";
import { contentHash, type KbEvent, type KbRoots } from "@wolfpack/kb-store/shared";
import type { Actor, KbChange, KbCommitRequest, KbCommitResponse } from "@wolfpack/protocol";
import type { HubEventDraft } from "../events/events.js";
import type { KbSettingsValues } from "@wolfpack/protocol";

/** The sweep's merge tuning from the KB settings. */
function tuningOf(s: KbSettingsValues) {
  const m = s.merge;
  return { mergeLow: m.low, mergeHigh: m.high, mergeMargin: m.margin, nearMissScore: m.nearMiss, mergeCandidates: m.candidates, mergeSizeLimit: m.sizeLimit };
}
import { watchSweepProgress } from "../kb/sweep-progress.js";
import { resolveEntrySection } from "@wolfpack/kb-read/entry-section";
import { CONTRIBUTIONS_LANE } from "../../ports/layout.js";
import { declaredWorkspaces } from "../../ports/pack-file.js";

export const SYSTEM_ACTOR: Actor = { id: "system", kind: "system" };
export const DEFAULT_CURATOR_POLL_MS = 60_000;
const DEFAULT_CLOSE_WAIT_MS = 15_000;

export interface CuratorOptions {
  /** Switch (default ON since F8; `false` = off: no lease, no timer, `runCuratorOnce` does nothing). Env HUBD_CURATOR in the hubd CLI: unset = on, 0/off/false = off. */
  enabled?: boolean;
  /** Set by the hub when `enabled` was not chosen (the default-on path): a fresh wolf-side lease at startup is then logged, not fatal; every tick skips while it lasts. */
  implicitStart?: boolean;
  /** The effective KB settings, read at the start of every tick (the hub's kb-settings.json). Absent: tuning defaults, knowledge on. */
  getSettings?: () => KbSettingsValues;
  /** Intake role re-check (contribute-role.ts): a reason when `wolf` may no longer contribute to `domain`; the item is then parked with it. */
  roleRefusal?: (wolf: string, domain: string) => string | undefined;
  /** Tick timer, ms (default 60000; 0 = no timer, tests call runCuratorOnce). */
  pollMs?: number;
  /** Path of a models.json (the resolved model table) for the engine. Env HUBD_CURATOR_MODELS. Default: loadModelTable()'s own lookup. */
  modelsFile?: string;
  /** Plug-in folder names (env HUBD_PLUGINS, comma-separated) the hub loads from the plug-ins folder before it builds the model table; see loadCuratorPlugins. */
  plugins?: string[];
  /** Test seam: the engine (default: createLibrarianEngine on the model table). */
  createEngine?: () => Engine;
  /** Embedding service URL / model for placement (env HUBD_EMBED_URL / HUBD_EMBED_MODEL in the CLI). Default: WOLFPACK_EMBED_URL / _MODEL or nomic-embed-text on 127.0.0.1:11434. NOTE: the sweep adds nomic's task prefixes keyed on the process-wide model name, so a non-nomic model needs WOLFPACK_EMBED_MODEL set as well. */
  embedUrl?: string;
  embedModel?: string;
  /** Test seam: the embedder (default: the KB's cached embedder; its URL/model come from embedUrl / embedModel). */
  getEmbedder?: () => CachedEmbedder;
  /** Test seam: clock (ms) for the status `finishedAt` (default Date.now). */
  now?: () => number;
  /** Called once per domain AFTER a sweep finished when sections there outgrew the split threshold (never inside the sweep; errors are logged). The server wires it to the rebuild requester. */
  onSplitDue?: (domain: string, sections: { id: string; count: number }[]) => void | Promise<void>;
  /** Opt-in (default false; env WOLFPACK_KB_AUTO_REBUILD_PREVIEW=1): the server previews a rebuild for a domain the sweep reports over the split threshold. Off: the sweep only logs "a rebuild is due" and the oversize sections are recorded. */
  autoRebuildPreview?: boolean;
  /** Test seam: split threshold (direct entries) for the sweep's own splits (default: the tree rules'). */
  splitAbove?: number;
  /** Re-placement of misfit entries: default TRUE = dry run (planned moves are logged, nothing is written). false (env WOLFPACK_KB_REPLACE_MISFITS=1) writes them. */
  replaceDryRun?: boolean;
  /** Test seam: run budget for the one item (see SweepTickOptions.budgetMs). */
  budgetMs?: number;
  /** How long close() waits for a tick in flight, ms (default 15000, under the unit's TimeoutStopSec=20). A tick still running after that stops writing (every writer call checks the closing flag) and the lease is released when it ends. */
  closeWaitMs?: number;
  /** Test seams: outer sweep budget, and the grace before a still-running aborted sweep is warned about (see SweepTickOptions). */
  outerBudgetMs?: number;
  abortGraceMs?: number;
  abortRepeatMs?: number;
  abortCapMs?: number;
  /** @internal TEST-ONLY: runs inside an entry write, after the file was read for the compare-and-set and before the commit (a racing writer). */
  afterEntryRead?: (entryId: string) => void;
  /** @internal TEST-ONLY: wraps the tick's writer (failure injection). */
  wrapWriter?: (w: SweepWriter) => SweepWriter;
  /** Test seam: the SDK warm-up run ~2 s after start() (default: the warm-up registered for the smart tier's provider, only when the engine is the real librarian engine). */
  warmSdk?: () => Promise<void>;
  /** @internal TEST-ONLY: called at the end of start() (simulates a later startup step failing). */
  afterStart?: () => void;
}

export interface CuratorRun {
  /** busy: a tick is already in flight (error says when it is a budget-aborted sweep that has not ended). */
  outcome: "idle" | "backoff" | "ran" | "skipped" | "busy";
  processed: number;
  created: number;
  merged: number;
  rejected: number;
  parked: number;
  remaining: number;
  /** Why it was skipped / paused, or the first item error of the tick. */
  error?: string;
}

export interface Curator {
  /** Start the timer (a no-op with pollMs 0 or when off). */
  start(): void;
  /** One tick now. Undefined when off or closing; outcome "busy" when a tick is already running. */
  runOnce(): Promise<CuratorRun | undefined>;
  /** Stop the timer, wait (bounded) for a tick in flight, release the lease. */
  close(): Promise<void>;
  /**
   * Stop new ticks (runOnce answers "skipped"), wait for the tick in flight (bounded by closeWaitMs), keep the lease, and hand back
   * the function that lets ticks run again. Pauses nest: ticks resume when the last holder resumes.
   */
  pause(): Promise<() => void>;
  /** Read-only state for the KB activity route: whether the curator is on, a sweep is running, and the last finished one (this process only). */
  status(): CuratorStatus;
}

interface CuratorStatus {
  enabled: boolean;
  running: boolean;
  /** ISO time since which a sweep that the outer budget aborted has not ended (it still holds the KB lock). Absent when none. */
  stuckSince?: string;
  last?: { finishedAt: string; processed: number; error?: string };
}

export interface CuratorDeps {
  dataDir: string;
  roots: KbRoots;
  /** The hub's contributions lane root (must be `<opsRoot>/contributions`; the lease lives in it). */
  inboxRoot: string;
  /** The receipts root the hub relays from (must be `<opsRoot>/receipts`: the sweep writes receipts there). */
  receiptsRoot: string;
  commit: (actor: Actor, req: KbCommitRequest) => Promise<KbCommitResponse>;
  exclusive: <T>(fn: () => T) => Promise<T | undefined>;
  emit: (draft: HubEventDraft) => void;
  options?: CuratorOptions;
  /** Disk access; the real files by default. */
  files?: SyncFilePort;
}

/** The engine the curator (and the rebuild preview) use: the test seam, else the librarian engine on the model table. */
export function curatorEngineFactory(o: CuratorOptions): () => Engine {
  return o.createEngine ?? (() => createLibrarianEngine(loadModelTable(o.modelsFile ? { file: o.modelsFile } : {}).table));
}
/** The embedder the curator (and the rebuild) use: the test seam, else the KB's cached embedder on embedUrl / embedModel / the process defaults. */
export function curatorEmbedderFactory(roots: KbRoots, o: CuratorOptions): () => CachedEmbedder {
  return (
    o.getEmbedder ??
    (() => {
      const env = resolveEmbedConfig();
      return createEmbedder(roots, { ...env, baseUrl: o.embedUrl ?? env.baseUrl, model: o.embedModel ?? env.model });
    })
  );
}

/** Load the plug-ins `o.plugins` names (same folder and rules as wolfd's wolf.yaml `plugins:`). Call once at hub startup, before the curator is created. */
export async function loadCuratorPlugins(o: CuratorOptions, env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  return o.plugins?.length ? loadPlugins({ enabled: o.plugins, env }) : [];
}

/** The warm-up for the real engine: the warm-up the smart tier's provider registered (built-in or plug-in), when no engine is injected. */
function defaultWarmSdk(o: CuratorOptions): (() => Promise<void>) | undefined {
  if (o.createEngine) return undefined;
  try {
    const table = loadModelTable(o.modelsFile ? { file: o.modelsFile } : {}).table;
    return warmFor(table.tiers.smart.provider);
  } catch {
    return undefined; // the tick reports a bad model table itself
  }
}

const SDK_WARM_DELAY_MS = 2000;
const MAX_BACKOFF_MS = 30 * 60_000;

const err1 = (e: unknown) => (e instanceof Error ? e.message : String(e)).split("\n")[0].slice(0, 300);

/**
 * The hubd SweepWriter. Every method refuses once `closing()` is true (the tick then fails its item, which stays queued).
 * `pending` counts, per entry id, the commitKb commits that already logged an entry_written: appendLedger drops one sweep-made
 * entry_written per pending commit (and only those), so each commit is logged exactly once. A commit that changed nothing, and a
 * patchEntry (the sweep adds no entry_written for it), never add to it.
 * The map lives and dies with the writer, which runTick builds fresh for every tick: it is NOT persisted. After a restart it is empty, so
 * an intent replayed at the next tick's start (kb/librarian/intent.ts) cannot rely on it; the intent compares the ledger's entry_written
 * count with the count it recorded (`written`) to tell whether commitKb already logged one for its commit.
 */
export function createHubSweepWriter(
  d: Pick<CuratorDeps, "commit" | "exclusive"> & { closing?: () => boolean; runId?: () => string | undefined },
  hooks: { afterEntryRead?: (id: string) => void } = {},
  files: SyncFilePort = createSyncFilePort(),
): SweepWriter & { pending: Map<string, number> } {
  const pending = new Map<string, number>();
  /** Run `fn` in the writer queue; the hub answers undefined only when it is shutting down (then the item fails and stays queued). */
  const excl = async <T>(fn: () => T): Promise<T> => {
    const r = await d.exclusive(() => ({ v: fn() }));
    if (r === undefined) throw new Error("the hub is shutting down");
    return r.v;
  };
  const fileOf = (roots: KbRoots, domain: string, path: string) => join(roots.kbBase, "domains", domain, path);
  const change = (roots: KbRoots, domain: string, path: string, content: string): KbChange | null => {
    const file = fileOf(roots, domain, path);
    const prev = files.read(file) ?? null;
    if (prev === content) return null;
    return prev === null
      ? { op: "create", domain, path, content, contentHash: contentHash(content), prevHash: null }
      : { op: "update", domain, path, content, contentHash: contentHash(content), prevHash: contentHash(prev) };
  };
  /** True when something was committed. */
  const commitFiles = async (roots: KbRoots, files: Array<{ domain: string; path: string; content: string }>, afterRead?: () => void): Promise<boolean> => {
    const changes = files.map((f) => change(roots, f.domain, f.path, f.content)).filter((c): c is KbChange => c !== null);
    afterRead?.();
    if (changes.length === 0) return false;
    await d.commit(SYSTEM_ACTOR, { changes, ...(d.runId?.() ? { runId: d.runId() } : {}) });
    return true;
  };
  /** Render with a sink, then commit what was rendered. */
  const collect = (render: (sink: (file: string, content: string) => void) => void) => {
    const out: Array<{ domain: string; path: string; content: string }> = [];
    render((file, content) => out.push({ domain: basename(dirname(file)), path: basename(file), content }));
    return out;
  };
  const stripStamp = (s: string) => s.replace(/^_Updated: .*_$/m, "");

  const w: SweepWriter = {
    async commitEntry(roots, entry) {
      const path = `entries/${entry.id}.md`;
      const next = renderEntry(entry);
      const file = fileOf(roots, entry.domain, path);
      const prev = files.read(file);
      if (prev !== undefined) {
        if (prev !== next) await excl(() => snapshotIfChanged(roots, entry.domain, entry.id, prev, next)); // keep what is overwritten (versions/)
      }
      if (await commitFiles(roots, [{ domain: entry.domain, path, content: next }], () => hooks.afterEntryRead?.(entry.id)))
        pending.set(entry.id, (pending.get(entry.id) ?? 0) + 1);
      // the entry has no section: line: list it in _sections.json under the writer lock right after its commit (until then it shows as Unplaced)
      if (entry.section) await excl(() => recordEntryMoves(roots, [{ id: entry.id, to: String(entry.section) }]));
    },
    async patchEntry(roots, domain, id, content) {
      await commitFiles(roots, [{ domain, path: `entries/${id}.md`, content }]);
    },
    // The idle-tick section-line strip: the same write as patchEntry, but the closing gate does not count it as an item.
    async patchMaintenance(roots, domain, id, content) {
      await commitFiles(roots, [{ domain, path: `entries/${id}.md`, content }]);
    },
    async appendLedger(roots, events) {
      // commitKb already wrote the entry_written of every entry committed above; a second one would double-count it.
      const left = new Map(pending);
      const rest = events.filter((e: KbEvent) => {
        const id = (e as { entryId?: string }).entryId ?? "";
        if ((e as { t?: string }).t !== "entry_written" || !(left.get(id) ?? 0)) return true;
        left.set(id, left.get(id)! - 1);
        return false;
      });
      if (rest.length > 0) await excl(() => appendLedger(roots, rest));
      for (const [id, n] of left) {
        if (n > 0) pending.set(id, n);
        else pending.delete(id);
      } // consumed only once the append went through
    },
    async syncDelivered(roots, domain, key) {
      // Rewrites entries in place (holder + members) and may snapshot versions: inside the writer queue. The revision scan records them.
      return excl(() => syncDelivered(roots, domain, key));
    },
    async writeSections(roots, sections) {
      await excl(() => writeSections(roots, sections));
    },
    async writeSectionsMerged(roots, sections, touched, moves) {
      // reconcile + re-read of the untouched domains + write in ONE hold of the lock: a kb-commits write (same queue) cannot land between them
      await excl(() => void writeSectionsMerged(roots, sections, touched, moves));
    },
    async writeDomainSections(roots, domain, sections, opts) {
      await excl(() => writeDomainMerged(roots, domain, sections, opts)); // read of the other domains + write in one lock hold
    },
    async renderDomain(roots, domain) {
      await commitFiles(
        roots,
        collect((sink) => {
          renderDomainIndex(roots, domain, sink);
          renderDomainDigest(roots, domain, sink);
        }),
      );
    },
    async renderRegistry(roots, reg) {
      try {
        const rendered = collect((sink) => void renderRegistry(roots, reg, [], sink)).filter((f) => {
          const file = fileOf(roots, f.domain, f.path);
          const cur = files.read(file);
          return cur === undefined || stripStamp(cur) !== stripStamp(f.content); // only the timestamp moved: no commit
        });
        await commitFiles(roots, rendered);
      } catch (e) {
        // A derived projection: the next tick re-renders it. Never fails the item that is already committed.
        console.warn(`hubd curator: _registry.md not updated (${err1(e)})`);
      }
    },
    writeReceipt: defaultSweepWriter.writeReceipt,
    markProcessed: defaultSweepWriter.markProcessed,
    quarantine: defaultSweepWriter.quarantine,
    // The hub's KB is not a git repo of its own (and `git -C` would climb into whatever repo holds the data dir): never commit.
  };
  // Closing gate. Once the curator is closing, only writes that OPEN a new item are refused (commitEntry, patchEntry, quarantine,
  // and a writeReceipt / markProcessed with no committed item: the reject and duplicate paths). After an item has committed
  // (`committed` is set by a successful commitEntry / patchEntry) every later write goes through, so the ledger append that marks
  // its contribution as seen, the Delivered sync, the receipt and the _processed move all complete: a routine restart must not
  // leave a live entry whose contribution is unseen (it would be created again on the next boot). The item ends at its
  // markProcessed. Derived renders and the final ledger/section writes are bounded and let through as well. The tick itself ends
  // soon after: the next item cannot open.
  // Its safety depends on sweep.ts handling exactly ONE item per tick (sweep.ts:412 `unseen.slice(0, 1)`) and on this writer being
  // created per tick (runTick): the flag is per item only because there is never a second item in the same writer's life.
  let committed = false;
  const OPENS = new Set(["commitEntry", "patchEntry", "patchMaintenance", "quarantine", "writeReceipt", "markProcessed"]);
  const gated = Object.fromEntries(
    Object.entries(w).map(([k, fn]) => [
      k,
      async (...args: unknown[]) => {
        if (d.closing?.() && OPENS.has(k) && !(committed && k !== "quarantine")) throw new Error("the hub is shutting down");
        const r = await (fn as (...a: unknown[]) => unknown)(...args);
        if (k === "commitEntry" || k === "patchEntry") committed = true;
        else if (k === "markProcessed") committed = false;
        // The unchanged path commits no entry but its ledger append marks the contribution seen: from there the item must finish
        // (its receipt), or the next boot retires the file as a duplicate without one.
        else if (k === "appendLedger" && (args[1] as Array<{ t?: string }> | undefined)?.some((e) => e.t === "contribution")) committed = true;
        return r;
      },
    ]),
  ) as unknown as SweepWriter;
  return Object.assign(gated, { pending });
}

export function createCurator(deps: CuratorDeps): Curator {
  let tickRunId: string | undefined; // the running sweep's id: stamped on its commits and its sweep events
  const o = deps.options ?? {};
  const enabled = o.enabled !== false;
  const pollMs = o.pollMs ?? DEFAULT_CURATOR_POLL_MS;
  let lease: LeaseHandle | undefined;
  let timer: NodeJS.Timeout | undefined;
  let warmTimer: NodeJS.Timeout | undefined;
  let inflight: Promise<CuratorRun | undefined> | undefined;
  let closing = false;
  let pausedBy = 0;
  let warnedWolf = false;
  let warnedPreflight = false;
  let failStreak = 0; // consecutive timer ticks that failed with nothing processed
  let backoffUntil = 0;
  let running = false;
  let last: CuratorStatus["last"];
  let stuckSince: number | undefined; // set while a sweep the outer budget aborted has not ended

  if (enabled && o.embedModel && !isNomicModel(o.embedModel) && process.env.WOLFPACK_EMBED_MODEL !== o.embedModel) {
    // The task prefix (nomic only) is keyed on the process-wide model name, which sweep.ts reads itself; an option cannot reach it.
    console.warn(
      `[curator] HUBD_EMBED_MODEL=${o.embedModel} is not a nomic model but WOLFPACK_EMBED_MODEL is not set to it: the embedding prefix logic still assumes ${resolveEmbedConfig().model}. Set WOLFPACK_EMBED_MODEL as well.`,
    );
  }

  if (enabled) {
    // Startup preconditions: the lane and receipts must be the hub's own (the sweep reads <opsRoot>/contributions and writes
    // <opsRoot>/receipts), and no wolf-side sweep may hold the KB.
    const want = join(deps.roots.opsRoot, CONTRIBUTIONS_LANE);
    if (deps.inboxRoot !== want) throw new Error(`HUBD_CURATOR needs the hub's own contributions lane (${want}); HUBD_INBOX_ROOT is ${deps.inboxRoot}`);
    const wantReceipts = join(deps.roots.opsRoot, "receipts");
    if (deps.receiptsRoot !== wantReceipts)
      throw new Error(`HUBD_CURATOR needs the hub's own receipts lane (${wantReceipts}); HUBD_RECEIPTS_ROOT is ${deps.receiptsRoot}`);
    const wolf = freshLeaseIn(wolfLeaseDirs(deps.roots), "wolf");
    if (wolf && o.implicitStart)
      console.warn(`[curator] a wolf-side sweep holds the sweep lease (pid ${wolf.pid} on ${wolf.host}); ticks are skipped while it does`);
    else if (wolf)
      throw new Error(
        `HUBD_CURATOR: a wolf-side sweep holds the sweep lease (pid ${wolf.pid} on ${wolf.host}); stop it (the librarian's sweep timer / kb sweep) before turning the hub curator on`,
      );
    const got = acquireLease([deps.inboxRoot], "hub");
    if (!got) throw new Error("HUBD_CURATOR: could not take the sweep lease (another sweeper holds it)");
    lease = got;
  }

  /**
   * Before a tick: the engine and (for the in-process ONNX embedder) the model dir must be usable. Returns the reason when not.
   * Injected test seams skip the check. A network embedder (ollama) is not probed: a down service shows as failed ticks, which back off.
   */
  const preflight = (): string | undefined => {
    try {
      if (!o.createEngine) curatorEngineFactory(o)();
      if (!o.getEmbedder) {
        const env = resolveEmbedConfig();
        if (env.provider === "onnx" && (!env.modelDir || !(deps.files ?? createSyncFilePort()).exists(env.modelDir)))
          throw new Error("WOLFPACK_EMBED_PROVIDER=onnx needs WOLFPACK_EMBED_MODEL_DIR to point at the model");
      }
      return undefined;
    } catch (e) {
      return err1(e);
    }
  };

  const runTick = async (settings: KbSettingsValues | undefined): Promise<CuratorRun> => {
    const t0 = Date.now();
    const runId = newRunId("sweep");
    tickRunId = runId;
    const tally = { processed: 0, created: 0, merged: 0, rejected: 0, parked: 0, remaining: 0 };
    let started = false;
    let finished = false;
    let pending = 0;
    let stopProgress: (() => void) | undefined;
    const emit = (d: HubEventDraft) => {
      if (d.type === "sweep_started") running = true;
      else if (d.type === "sweep_finished") {
        running = false;
        last = { finishedAt: new Date((o.now ?? Date.now)()).toISOString(), processed: d.processed, ...(d.error ? { error: d.error } : {}) };
      }
      try {
        deps.emit(d);
      } catch {
        /* a bad subscriber never breaks the sweep */
      }
    };
    const finish = (error?: string) => {
      if (!started || finished) return;
      finished = true;
      stopProgress?.();
      stopProgress = undefined;
      emit({ type: "sweep_finished", runId, ...tally, durationMs: Date.now() - t0, ...(error ? { error } : {}) });
    };
    const onEvent = (e: SweepEvent) => {
      if (finished) return;
      if (e.type === "started") {
        if (started) return;
        started = true;
        pending = e.pending;
        emit({ type: "sweep_started", runId, pending: e.pending });
        // sweep_progress: the sweep rewrites sweep-current.json when an item starts and when its route is known; observe it from here.
        stopProgress = watchSweepProgress(
          deps.roots.denLocal,
          (c) => {
            if (!finished && !closing)
              emit({ type: "sweep_progress", from: c.from, denTopicId: c.denTopicId, startedAt: c.startedAt, ...(c.route ? { route: c.route } : {}) });
          },
          t0 - 1000,
        );
      } else {
        if (!started) return;
        tally.processed++;
        if (e.outcome === "create") tally.created++;
        else if (e.outcome === "merge") tally.merged++;
        else if (e.outcome === "reject") tally.rejected++;
        else tally.parked++;
        const where = e.entryId && (e.outcome === "create" || e.outcome === "merge") ? resolveEntrySection(deps.roots, e.entryId) : undefined;
        emit({
          type: "sweep_item",
          runId,
          from: e.from,
          denTopicId: e.denTopicId,
          outcome: e.outcome,
          ...(e.entryId ? { entryId: e.entryId } : {}),
          ...(e.decision ? { decision: e.decision } : {}),
          ...(where
            ? {
                domain: where.domain,
                ...(where.section ? { section: where.section } : {}),
                ...(where.sectionPath?.length ? { sectionPath: where.sectionPath } : {}),
                ...(where.sectionTitle ? { sectionTitle: where.sectionTitle } : {}),
              }
            : {}),
        });
      }
    };
    const splitDue: Array<[string, { id: string; count: number }[]]> = [];
    let cleanTick = false; // set only when runSweepTick returned; a throw, abort or close drops the collected calls
    const flushSplitDue = () => {
      const calls = splitDue.splice(0);
      if (!cleanTick || closing) return;
      for (const [domain, list] of calls) {
        void Promise.resolve()
          .then(() => o.onSplitDue?.(domain, list))
          .catch((e) => console.warn(`[curator] onSplitDue ${domain} failed: ${err1(e)}`));
      }
    };
    const base = createHubSweepWriter({ ...deps, closing: () => closing, runId: () => tickRunId }, { afterEntryRead: o.afterEntryRead }, deps.files);
    const writer = o.wrapWriter ? o.wrapWriter(base) : base;
    try {
      const tick = await stallTracker.wrap("curator:tick", () =>
        runSweepTick({
          track: stallTracker.begin,
          roots: deps.roots,
          lane: CONTRIBUTIONS_LANE,
          writer,
          createEngine: curatorEngineFactory(o),
          leaseOwner: "none", // the hub lease is held by this curator for its whole life
          declared: () => new Set(Object.keys(declaredWorkspaces(deps.dataDir))), // the gate is the pack's workspaces
          idleBacklog: true, // only the hub spends LLM calls on the split backlog with nothing queued; wolves never do
          ...(o.getEmbedder
            ? { getEmbedder: o.getEmbedder }
            : o.embedUrl || o.embedModel
              ? {
                  getEmbedder: () => {
                    const env = resolveEmbedConfig();
                    return createEmbedder(deps.roots, { ...env, baseUrl: o.embedUrl ?? env.baseUrl, model: o.embedModel ?? env.model });
                  },
                }
              : {}),
          budgetMs: o.budgetMs,
          outerBudgetMs: o.outerBudgetMs,
          abortGraceMs: o.abortGraceMs,
          abortRepeatMs: o.abortRepeatMs,
          abortCapMs: o.abortCapMs,
          onSweepStuck: (stuck) => {
            stuckSince = stuck ? (o.now ?? Date.now)() : undefined;
          },
          notePoster: null, // work link-back notes stay queued; the hub owns the work ledger and has no Work API to post to
          notify: (m) => console.log(`[curator] ${m}`),
          alert: (m) => console.warn(`[curator] ${m}`),
          onEvent,
          ...(o.roleRefusal ? { contributeGate: (c) => o.roleRefusal!(c.from, c.domainHint) } : {}),
          replaceDryRun: o.replaceDryRun !== false,
          ...(settings ? { tuning: tuningOf(settings) } : {}),
          ...(o.splitAbove !== undefined ? { splitAbove: o.splitAbove } : {}),
          ...(o.onSplitDue ? { onSplitDue: (domain: string, list: { id: string; count: number }[]) => void splitDue.push([domain, list]) } : {}),
        }),
      );
      const r = tick.sweep;
      cleanTick = tick.outcome === "ran" && !r.paused && !r.errors;
      const error = r.errors > 0 ? (r.failures[0]?.reason ?? r.paused ?? "an item failed") : undefined;
      tally.remaining = r.remaining; // parked / processed are the per-item counts the events already carried
      finish(error);
      return {
        outcome: tick.outcome,
        processed: r.processed,
        created: r.created,
        merged: r.merged,
        rejected: r.rejected,
        parked: r.parked.length,
        remaining: r.remaining,
        ...((error ?? r.paused) ? { error: error ?? r.paused } : {}),
      };
    } catch (e) {
      const msg = err1(e);
      console.error("[curator] sweep failed:", msg);
      tally.remaining = Math.max(0, pending - tally.processed);
      finish(msg);
      return { outcome: "ran", ...tally, error: msg };
    } finally {
      stopProgress?.(); // also a tick that ended without a sweep_finished
      stopProgress = undefined;
      flushSplitDue(); // after the sweep: the hook never runs inside it
    }
  };

  const runOnce = (): Promise<CuratorRun | undefined> => {
    if (!enabled || closing) return Promise.resolve(undefined);
    const settings = o.getSettings?.(); // read once per tick and passed down
    if (settings && (!settings.knowledge.enabled || !settings.curator.enabled)) {
      return Promise.resolve({
        outcome: "skipped",
        processed: 0,
        created: 0,
        merged: 0,
        rejected: 0,
        parked: 0,
        remaining: 0,
        error: settings.knowledge.enabled ? "curator.enabled is off in the KB settings" : "knowledge.enabled is off",
      });
    }
    // A sweep the cap gave up on still holds the KB lock: a new tick would hit KbLockBusy, which sweep.ts turns into an empty "ran". Say so instead.
    if (stuckSince !== undefined)
      return Promise.resolve({
        outcome: "busy",
        processed: 0,
        created: 0,
        merged: 0,
        rejected: 0,
        parked: 0,
        remaining: 0,
        error: `the previous sweep is still running (stuck since ${new Date(stuckSince).toISOString()})`,
      });
    if (inflight)
      return Promise.resolve({
        outcome: "busy",
        processed: 0,
        created: 0,
        merged: 0,
        rejected: 0,
        parked: 0,
        remaining: 0,
        error: "a tick is already running",
      });
    if (pausedBy > 0)
      return Promise.resolve({
        outcome: "skipped",
        processed: 0,
        created: 0,
        merged: 0,
        rejected: 0,
        parked: 0,
        remaining: 0,
        error: "paused for a KB rebuild",
      });
    if (freshLeaseIn(wolfLeaseDirs(deps.roots), "wolf")) {
      if (!warnedWolf) console.warn("[curator] skipped: a wolf-side sweep holds the sweep lease");
      warnedWolf = true;
      return Promise.resolve({
        outcome: "skipped",
        processed: 0,
        created: 0,
        merged: 0,
        rejected: 0,
        parked: 0,
        remaining: 0,
        error: "a wolf-side sweep holds the sweep lease",
      });
    }
    warnedWolf = false;
    const unavailable = preflight();
    if (unavailable) {
      if (!warnedPreflight) console.warn(`[curator] skipped: ${unavailable}`);
      warnedPreflight = true;
      return Promise.resolve({
        outcome: "skipped",
        processed: 0,
        created: 0,
        merged: 0,
        rejected: 0,
        parked: 0,
        remaining: 0,
        error: `model or embedder unavailable: ${unavailable}`,
      });
    }
    warnedPreflight = false;
    const p = runTick(settings).finally(() => {
      inflight = undefined;
    });
    inflight = p;
    return p;
  };

  return {
    status: () => ({ enabled, running, ...(stuckSince !== undefined ? { stuckSince: new Date(stuckSince).toISOString() } : {}), ...(last ? { last } : {}) }),
    start() {
      if (!enabled || pollMs <= 0 || timer) return;
      // Timer ticks back off after consecutive failures (nothing processed and an error): the wait doubles per failure, up to 30 min.
      // A manual runOnce is never delayed.
      timer = setInterval(() => {
        if (Date.now() < backoffUntil) return;
        void runOnce().then(
          (r) => {
            const failed = r !== undefined && r.outcome === "ran" && r.processed === 0 && r.error !== undefined;
            if (!failed) {
              failStreak = 0;
              backoffUntil = 0;
              return;
            }
            failStreak++;
            backoffUntil = Date.now() + Math.min(pollMs * 2 ** failStreak, MAX_BACKOFF_MS);
          },
          (e) => console.error("[curator] tick failed:", err1(e)),
        );
      }, pollMs);
      timer.unref();
      try {
        // read-only look at the dual-write state (section lines vs entryIds); the first tick heals any disagreement
        const report = membershipReport(deps.roots);
        const bad = report.filter((r) => r.disagreements > 0);
        console.log(
          `[curator] membership: ${report.reduce((n, r) => n + r.entries, 0)} entries in ${report.length} domain(s), ${bad.length ? `disagreements: ${bad.map((r) => `${r.domain}=${r.disagreements}`).join(", ")} (the first tick heals them)` : "entryIds agree with the section lines"}`,
        );
      } catch (e) {
        console.warn(`[curator] membership check failed: ${err1(e)}`);
      }
      const warm = o.warmSdk ?? defaultWarmSdk(o);
      if (warm) {
        warmTimer = setTimeout(() => {
          warmTimer = undefined;
          if (closing) return;
          const t0 = Date.now();
          void warm().then(
            () => console.log(`[curator] sdk warmed in ${Date.now() - t0}ms`),
            (e) => console.warn(`[curator] sdk warm-up failed: ${err1(e)}`),
          );
        }, SDK_WARM_DELAY_MS);
        warmTimer.unref();
      }
      o.afterStart?.();
    },
    runOnce,
    async pause() {
      if (stuckSince !== undefined)
        throw new HubError(
          "busy",
          `the previous sweep is still running (stuck since ${new Date(stuckSince).toISOString()}); it holds the KB lock, retry after it ends`,
        );
      pausedBy++;
      const p = inflight;
      if (p) {
        let to: NodeJS.Timeout | undefined;
        await Promise.race([p.catch(() => undefined), new Promise<void>((r) => (to = setTimeout(r, o.closeWaitMs ?? DEFAULT_CLOSE_WAIT_MS)))]);
        if (to) clearTimeout(to);
        if (inflight) {
          // still running after the bounded wait: it holds an old view and could commit later, so do not hand out the lock
          pausedBy--;
          throw new HubError("busy", "a curator tick is still running; retry");
        }
        if (stuckSince !== undefined) {
          // the hard cap fired during the wait: the old sweep is alive and holds the KB lock
          pausedBy--;
          throw new HubError(
            "busy",
            `the previous sweep is still running (stuck since ${new Date(stuckSince).toISOString()}); it holds the KB lock, retry after it ends`,
          );
        }
      }
      let done = false;
      return () => {
        if (!done) {
          done = true;
          pausedBy--;
        }
      };
    },
    async close() {
      closing = true; // from here every writer call of a tick in flight is refused
      if (timer) clearInterval(timer);
      timer = undefined;
      if (warmTimer) clearTimeout(warmTimer);
      warmTimer = undefined;
      const p = inflight;
      if (p) {
        let to: NodeJS.Timeout | undefined;
        await Promise.race([p.catch(() => undefined), new Promise<void>((r) => (to = setTimeout(r, o.closeWaitMs ?? DEFAULT_CLOSE_WAIT_MS)))]);
        if (to) clearTimeout(to);
      }
      // The lease can be released while a stuck sweep (one the hard cap stopped waiting for) is still alive. That is safe: every
      // writer call of that sweep checks `closing`; a call that opens a new item is refused, including one in the middle of an item
      // that has not committed yet (an item already committed finishes, see the gate above). The KB lock heartbeat
      // keeps running while the old sweep is alive, so wolf-side sweepers or a rebuild get `KbLockBusy`. So the release is not
      // chained onto that sweep.
      const l = lease;
      lease = undefined;
      if (!l) return;
      // The lease stays while a tick is still running (it keeps heartbeating); it goes when that tick ends.
      if (inflight)
        void inflight.then(
          () => l.release(),
          () => l.release(),
        );
      else l.release();
    },
  };
}

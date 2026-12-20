/**
 * Wolf consolidator — the core pipeline.
 *
 * Takes a session's OM memory and promotes it into the wolf's den, then emits
 * contribution deltas to the shared KB. Deterministic — no LLM in this stage.
 *
 * The den is PRIVATE working memory; the KB (The librarian's sweep) is the curated truth
 * and owns merging/clustering/relations. So we do NOT read the whole den or run
 * a model to merge against it here. We upsert session topics by stable slug id
 * and let the KB registry do the scalable merge.
 *
 * Flow:
 *   1. Read session topics (OM output); bail if none / already consolidated
 *   2. Upsert each session topic into the den by id (create or update)
 *   3. emitDelta each to the Librarian inbox (hash-guarded, no LLM)
 *   4. Update den journey
 *   5. Regenerate den index
 *   6. Mark session as consolidated
 */
import { refuseTagged } from "../den/tag-guard.js";
import type { Engine } from "@wolfpack/engine";
import { promoteTopics } from "../den/distill.js";
import type { KbPort } from "../kb-port/kb-port.js";
import { isSafeSegment, type KbRoots } from "@wolfpack/kb-core";
import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { readTopics, readEvictedTopics, readJourney, type TopicFile } from "../session/memory.js";
import {
  readDenJourney,
  readPlacedDenTopics,
  writeDenTopic,
  bodyHash,
  readDenTopicStates,
  gateDenTopic,
  writeDenJourney,
  markSessionConsolidated,
  ensureDenDirs,
  type DenConfig,
} from "../den/den.js";
import { renderDenIndex } from "../den/den-index.js";
import { denTopicStates, isAbsorbed, reconcileDen } from "../den/den-reconcile.js";
import { denLayout, parsePlace, placeDir, type Place } from "../den/layout.js";
import { readPromoteState } from "../pool/promote-state.js";

const LEGACY_WRITE_SLACK_MS = 2 * 60 * 1000;

/** True when the den file's body is what consolidate last wrote: the hash matches, or (no hash) the mtime sits at `updated`. */
function isConsolidateWritten(s: { sessionHash: string | null; body: string; updated: string; mtimeMs: number }): boolean {
  if (s.sessionHash) return s.sessionHash === bodyHash(s.body);
  const at = Date.parse(`${s.updated.trim().replace(" ", "T")}Z`);
  return !Number.isNaN(at) && Math.abs(s.mtimeMs - at) <= LEGACY_WRITE_SLACK_MS;
}

/** Den topics are working memory: past this size the consolidator is asked to split, and we log (no rejection). */
export const TOPIC_SOFT_CAP = 8000;

export interface ConsolidateOptions {
  /** The engine instance (with provider + model config) */
  engine: Engine;
  /** Wolf den configuration */
  den: DenConfig;
  /** Path to .memory/ root (project-level) */
  memoryRoot: string;
  /** Session ID to consolidate */
  sessionId: string;
  /** KB storage roots; enables emitting contribution deltas to the librarian. */
  kbRoots?: KbRoots;
  /** The KB door. Required when topics are promoted (`kbRoots` set and `skipClaims` off). */
  kb?: KbPort;
  /** Default domain hint for emitted deltas (a declared domain name). */
  defaultDomain?: string;
  /** The wolf's subscribed domains; a delta hinted for any other domain is refused. */
  allowedDomains?: readonly string[];
  /** Skip emitting deltas to the KB. */
  skipClaims?: boolean;
  /** Promote only these session topics (the promote pass chooses them). Omitted: all, as before. */
  onlyIds?: readonly string[];
  /** Resolved routing hints by topic id (from the promote pass): the emit target for that topic. */
  targets?: Record<string, string>;
  /** Optional progress sink — called with human-readable status lines as the
   *  pipeline advances, so a UI can show what is actually being processed. */
  onProgress?: (msg: string) => void;
  /** Called per contribution written to the KB inbox (metadata only). */
  onEmit?: (c: { id: string; denTopicId: string; domain: string }) => void;
  /** Called per den topic the reconcile step archived because the KB absorbed it. `entryId` is null for a rejected topic. */
  onArchive?: (a: { id: string; entryId: string | null }) => void;
}

export interface ConsolidateResult {
  sessionId: string;
  topicsProcessed: number;
  topicsMerged: number;
  topicsCreated: number;
  topicsSkipped: number;
  claimsSubmitted: number;
  /** Topics held in the den (log-like, `promotable: false`) and not emitted. */
  topicsHeld: number;
  /** Topics whose distill/emit failed and stay pending for the next promote. */
  distillPending?: number;
  /** Re-promotes skipped because the change since the last emitted version is trivial. */
  trivialSkipped: number;
  /** Per-topic outcomes for the topics that were written (create/merge). */
  details: Array<{ title: string; change: "create" | "merge" }>;
}

/**
 * Run the wolf consolidation pipeline for a single session.
 */
export async function consolidateSession(
  options: ConsolidateOptions
): Promise<ConsolidateResult> {
  const {
    engine,
    den,
    memoryRoot,
    sessionId,
    kbRoots,
    defaultDomain = "wolfpack",
    skipClaims = false,
    onProgress,
  } = options;

  // NOTE: we intentionally do NOT bail when this session was promoted before.
  // Promotion is now a cheap, idempotent upsert (deterministic den write +
  // hash-guarded emitDelta), so re-promoting a long-lived session must pick up
  // whatever Stage-1 has consolidated SINCE the last promote. The old
  // session-level "already consolidated" guard existed only to avoid re-running
  // the expensive O(den) LLM merge, which no longer exists — and it silently
  // stranded every topic created after the first promote.
  ensureDenDirs(den.denRoot);

  // Step 0: Reconcile den topics the KB has absorbed
  if (kbRoots) {
    try {
      const r = reconcileDen(den.denRoot, kbRoots, den.wolfName);
      onProgress?.(`reconciled: ${r.archived.length} archived, ${r.pending.length} pending`);
      for (const a of r.archived) {
        try { options.onArchive?.(a); } catch { /* an observer never breaks promote */ }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onProgress?.(`reconcile skipped: ${msg}`);
    }
  }

  // Step 1: Read session memory
  const sessionDir = join(memoryRoot, sessionId);
  // Topics evicted by the cap (memory.consolidation.maxTopics) are still session knowledge: promote reads them too.
  const live = readTopics(sessionDir);
  const liveIds = new Set(live.map((t) => t.id));
  // An evicted topic sharing an id with a live one is promoted under an in-memory renamed id, so both bodies go through.
  const evictedTopics = readEvictedTopics(sessionDir).map((t) =>
    liveIds.has(t.id) ? { ...t, id: `${t.id}-evicted-${t.filename.replace(/\.md$/, "").replace(/[^A-Za-z0-9_-]/g, "")}` } : t,
  );
  const only = options.onlyIds ? new Set(options.onlyIds) : null;
  // A chosen, promotable den topic with no session copy (written straight into the den) still promotes: the den file is
  // its source. A topic with a session copy is read from there, so it is never emitted twice.
  // It goes through the same gates as a session copy: work-tagged ones are refused below (the tags are carried), a parked
  // topic (promote state) or one the KB is waiting on a domain for stays out, and an evicted copy chosen under its renamed id is that topic.
  const sessionIds = new Set([...live, ...evictedTopics].map((t) => t.id));
  const sessionList = [...sessionIds];
  const parkedHere = (id: string): boolean => readPromoteState(den.denRoot).topics[id]?.state === "parked";
  const waiting = kbRoots
    ? new Set(denTopicStates(den.denRoot, kbRoots, den.wolfName).filter((s) => s.status.kind === "parked" || s.status.kind === "awaiting-domain").map((s) => s.topic.id))
    : new Set<string>();
  const denOnly: TopicFile[] = only
    ? readPlacedDenTopics(den.denRoot)
        .filter((d) => only.has(d.id) && d.promotable && !sessionIds.has(d.id) && !parkedHere(d.id) && !waiting.has(d.id))
        .filter((d) => !sessionList.some((s) => s.startsWith(`${d.id}-evicted-`) && only.has(s)))
        .map((d) => ({
          id: d.id, title: d.title, summary: d.summary, updated: d.updated, body: d.body, filename: basename(d.filePath),
          ...(d.domain ? { domain: d.domain } : {}),
          ...(d.work ? { work: d.work } : {}),
          ...(d.feature ? { feature: d.feature } : {}),
          ...(d.keepLocal ? { keepLocal: true } : {}),
          ...(d.routingHint ? { routingHint: d.routingHint } : {}),
        }))
    : [];
  const sessionTopics = refuseTagged([...live, ...evictedTopics, ...denOnly], onProgress).filter((t) => !only || only.has(t.id));
  const sessionJourney = readJourney(sessionDir);
  if (sessionTopics.length === 0) {
    onProgress?.("no session topics to promote — nothing to do");
    markSessionConsolidated(den.denRoot, sessionId, 0);
    return {
      sessionId,
      topicsProcessed: 0,
      topicsMerged: 0,
      topicsCreated: 0,
      topicsSkipped: 0,
      claimsSubmitted: 0,
      topicsHeld: 0,
      trivialSkipped: 0,
      details: [],
    };
  }

  // Step 2+3: Promote session topics into the den — DETERMINISTIC, no LLM.
  //
  // Architecture note: the den is this wolf's PRIVATE working copy; the shared
  // KB (The librarian's sweep) is the curated source of truth and already owns the real
  // work — clustering related topics, deriving relations (embeddings), and
  // maintaining the per-domain registry that maps each den topic → a canonical
  // topic. So promote no longer reads the whole den or asks a model to merge
  // against it (that was O(den) and unbounded). It upserts each session topic by
  // its stable slug id and emits a delta to the KB. Merging happens there, where
  // it scales. This makes promote O(session topics) and flat as the den grows.
  //
  // No data is lost by not merging den-side: emitDelta records every body as a
  // hash-chained contribution in the librarian inbox, so the KB retains full
  // history and produces the merged canonical entry.
  onProgress?.(`promoting ${sessionTopics.length} session topic(s) to den:`);

  let merged = 0;
  let created = 0;
  let skipped = 0;
  let held = 0;
  const updatedTopics: Array<{
    id: string;
    title: string;
    summary: string;
    body: string;
    domain?: string;
    sessionHash?: string;
    change: "create" | "merge";
    target?: string;
  }> = [];

  const now = new Date().toISOString().replace("T", " ").slice(0, 16);
  // Existing den files by frontmatter id: the same key promote reads them by, so a renamed file is still guarded.
  const denStates = readDenTopicStates(den.denRoot);
  const focus = denLayout(den.denRoot) === "focus";
  // Focus layout: the stamp the consolidation put on the session topic; an existing workspace placement is never moved.
  const placeOf = (t: { place?: string }, current?: Place): Place | undefined => {
    if (!focus) return undefined;
    if (current?.kind === "workspace") return current;
    return (t.place ? parsePlace(t.place) : undefined) ?? current; // none: writeDenTopic files it (existing place, else inbox)
  };

  for (const t of sessionTopics) {
    // The id names a den file and a KB key: one bad id is skipped, not fatal.
    if (!isSafeSegment(t.id)) {
      skipped++;
      onProgress?.(`  skipped topic with unsafe id ${JSON.stringify(t.id)}`);
      continue;
    }
    // Already in the KB with exactly this content: nothing to stage.
    if (kbRoots && isAbsorbed(kbRoots, den.wolfName, t.id, t.body)) {
      skipped++;
      continue;
    }
    // An existing den file is the source of truth: when its body is not what consolidate last wrote (hash in the
    // frontmatter; a file with no hash has unknown origin), it was edited by hand and the session copy never replaces it.
    // A file with no hash is a legacy one: the session rewrite and this den write are different entry points and no
    // previous session body is kept, so there is nothing to compare with. Consolidate writes `updated` and the file together, so a file whose mtime is
    // within 2 minutes of `updated` is consolidate's own; a later edit moves the mtime away.
    const existing = denStates.get(t.id);
    const untouched = !!existing && isConsolidateWritten(existing);
    if (existing && !untouched && existing.body !== t.body.trim()) {
      // Edited by hand: the den file stays the truth. Logged only for a no-hash file (a finite set: the first stamp ends it),
      // so a legacy file frozen by a moved mtime is visible without a line per run.
      if (!existing.sessionHash) onProgress?.(`  den topic ${t.id} has no session_hash and differs from the session copy; kept as edited by hand`);
      continue;
    }
    // "merge" = updating an existing den topic with the same id; "create" = new.
    const change: "create" | "merge" = existing ? "merge" : "create";
    const topic = {
      id: t.id,
      title: t.title,
      summary: t.summary,
      updated: now,
      body: t.body,
      domain: t.domain,
      sessionHash: bodyHash(t.body),
    };

    const gate = gateDenTopic(t);
    const place = placeOf(t, existing?.place);
    writeDenTopic(den.denRoot, { ...topic, ...gate }, existing ? { filePath: existing.filePath, refreshMeta: untouched || existing.body === t.body.trim() } : undefined, place);
    onProgress?.(`  ${change === "merge" ? "updated" : "created"}: ${t.title}`);
    if (t.body.length > TOPIC_SOFT_CAP) onProgress?.(`  topic over ${TOPIC_SOFT_CAP} chars (${t.body.length}): ${t.id} — should be split by subject`);
    if (!gate.promotable) {
      held++;
      onProgress?.(`  held back (not promotable): ${t.id} — ${gate.promotableReason}`);
      continue;
    }
    updatedTopics.push({ ...topic, change, ...(options.targets?.[t.id] ? { target: options.targets[t.id] } : {}) });

    if (change === "merge") merged++;
    else created++;
  }
  if (skipped > 0) onProgress?.(`  unchanged and already in the KB: ${skipped} skipped`);

  // Step 5: Distill each changed topic into KB-grade contributions and emit
  // them to the Librarian inbox. The den topic stays private working memory;
  // what reaches the KB is converted knowledge (see distill.ts). Unchanged raw
  // topics cost no LLM call; a failed distill leaves the topic pending.
  let claimsSubmitted = 0;
  let trivialSkipped = 0;
  let distillPending = 0;

  if (!skipClaims && kbRoots && updatedTopics.length > 0) {
    if (!options.kb) throw new Error("promoting to the KB needs a KbPort (options.kb)");
    const stats = await promoteTopics(updatedTopics, {
      engine,
      kb: options.kb,
      roots: kbRoots,
      wolf: den.wolfName,
      defaultDomain,
      allowedDomains: options.allowedDomains,
      session: sessionId,
      onProgress,
      onEmit: options.onEmit,
      onHold: (t, reason) => {
        const full = updatedTopics.find((x) => x.id === t.id);
        let file = denStates.get(t.id)?.filePath; // rewrite in place: keeps hand-set fields, no second file for a renamed one
        const at = denStates.get(t.id);
        // The topic was written (and possibly moved) above: its file now lives in its resolved place.
        const placeNow = focus ? placeOf(sessionTopics.find((x) => x.id === t.id) ?? {}, at?.place) : undefined;
        // A moved file is now at the new place's path (the stale one was removed by the write).
        if (placeNow && placeNow.kind !== "legacy" && file && dirname(file) !== placeDir(den.denRoot, placeNow)) file = join(placeDir(den.denRoot, placeNow), `${t.id}.md`);
        if (full) writeDenTopic(den.denRoot, { ...full, updated: now, promotable: false, promotableReason: reason }, file ? { filePath: file, refreshMeta: true } : undefined, placeNow);
      },
    });
    claimsSubmitted = stats.emitted;
    trivialSkipped = stats.trivialSkipped;
    distillPending = stats.pending;
    held += stats.held;
    onProgress?.(`  distill: ${stats.distilled} distilled, ${stats.split} split, ${stats.held} held, ${stats.pending} pending`);
  }

  if (held > 0) onProgress?.(`  held back: ${held}`);
  if (trivialSkipped > 0) onProgress?.(`  trivial change since last emit: ${trivialSkipped} skipped`);

  // Step 6: Update journey
  if (sessionJourney) {
    const currentJourney = readDenJourney(den.denRoot);
    const updatedJourney = await updateJourney(
      engine,
      currentJourney,
      sessionJourney
    );
    writeDenJourney(den.denRoot, updatedJourney);
  }

  // Step 7: Regenerate den index
  renderDenIndex(den.denRoot);

  // Step 8: Mark consolidated
  markSessionConsolidated(den.denRoot, sessionId, sessionTopics.length);

  return {
    sessionId,
    topicsProcessed: sessionTopics.length,
    topicsMerged: merged,
    topicsCreated: created,
    topicsSkipped: skipped,
    claimsSubmitted,
    topicsHeld: held,
    trivialSkipped,
    ...(distillPending ? { distillPending } : {}),
    details: updatedTopics.map((t) => ({ title: t.title, change: t.change })),
  };
}

// ── Helpers ─────────────────────────────────────────────────────────────────

async function updateJourney(
  engine: Engine,
  currentJourney: string | null,
  sessionJourney: string
): Promise<string> {
  // For now, append the session journey to the den journey.
  // Use the LLM to merge and compress if we want to get fancy later.
  const current = currentJourney ?? "";
  const date = new Date().toISOString().split("T")[0];

  // Simple append for v1 — the LLM journey update can be added when needed
  const segment = `\n## ${date}\n${sessionJourney}\n`;
  return (current + segment).trim();
}

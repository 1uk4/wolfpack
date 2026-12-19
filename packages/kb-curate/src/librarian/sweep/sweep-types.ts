// split from sweep.ts: pure move, no logic change.
import { listDomainDirs, listEntryIds } from "@wolfpack/kb-store/store";
import { dirname, join } from "node:path";
import { SWEEP } from "@wolfpack/engine";
import { type KbEvent, type ParsedContribution, contentHash } from "@wolfpack/kb-store/shared";
import { requeueOverflow } from "../intake.js";
import { type SweepWriter } from "./sweep-writer.js";
import { cosine, type Embedder } from "../state/embed.js";
import { type EntryVector } from "../tree/route.js";
import { survivorOf } from "@wolfpack/kb-store/store";
import { type SplitDueHook } from "./sweep-replace.js";
import type { TreeRules } from "../tree/tree-rules.js";
import { type Namer } from "../rebuild/rebuild.js";
import { type Partitioner, type SplitCache } from "../tree/llm-split.js";
import { type Alert } from "../state/backoff.js";
import {
  SectionId,
  type Section } from "@wolfpack/kb-core/knowledge";
import type { Engine } from "@wolfpack/engine";
import type { Timings } from "./timings.js";

/** Sections of a domain, closest centroid first. */
export function domainSectionsByFit(sections: Section[], domain: string, vec: number[]): Section[] {
  return sections
    .filter((s) => s.domain === domain && Array.isArray(s.centroid) && s.centroid.length === vec.length)
    .sort((a, b) => cosine(vec, b.centroid as number[]) - cosine(vec, a.centroid as number[]));
}
import { type KbRoots, type DecisionSummary, type DecisionRouting } from "@wolfpack/kb-store/shared";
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
export function mkSectionId(domain: string): SectionId {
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
    ...(r.warning ? { warning: r.warning } : {}) };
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
    filePath: join(dirname(c.filePath), `${c.denTopicId}~split-${slug}.md`) };
}


/** Clamp a routing score into the Placement.fit [0,1] range. Guards against a
 *  cosine FP overshoot (>1) or a reused _unplaced score (<0) hard-failing the
 *  whole contribution at schema-parse time. */
export function clampFit(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

export function emptyResult(): SweepResult {
  return {
    processed: 0, created: 0, merged: 0, rejected: 0, errors: 0,
    unclassified: 0, touchedDomains: [], failures: [], parked: [], remaining: 0 };
}

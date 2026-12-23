/**
 * Wolfpack Memory Extension — Unified Implementation
 *
 * Supports both pi and pi-durable runtimes through the unified extension API.
 * Core logic lives in @wolfpack/memory package.
 */
import { isUseOn, providersByCapability, offMessage } from "@wolfpack/client/runtime";
import { keyUsesFileFor, readKeyUses } from "@wolfpack/client/node";
import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";

import { join } from "node:path";
import { resolveWolfHome } from "./wolf-home.js";
import {
  defineExtension,
  section,
  Type,
  type ExtensionContext,
  type ToolContext,
  type ToolResult,
  type HookContext,
  type AssistantMessage,
  type ConversationMessage,
} from "@wolfpack/engine/extension";
import {
  observe,
  renderDenContext,
  renderRetiredContext,
  renderKbAccess,
  reconcileDen,
  serializeBranchEntries,
  chunkSerialized,
  buildDomainContext,
  withPoolLock,
  type RawObservation,
} from "@wolfpack/memory";
import { consolidatePool, durableSessionTopics, promoteSessionTopics, stripSupersededNotes, type ConsolidationResult } from "@wolfpack/wolfd/memory";
import { registerMemoryActions, unregisterMemoryActions, type MemoryActions, type PromoteOutcome } from "./memory-actions.js";
import { HttpWorkRecordStore } from "@wolfpack/memory";
import { memoryEmitter } from "./memory-events.js";
import { crawlMode, noteToolCalls, sweepStaleMarkers } from "./crawl-mode.js";
import { forgetCompletions, readBoundTask } from "./unified-tasks.js";
import { resolveBindingRoot } from "./conversation-binding.js";
import { sharedFeature, subagentReportTag } from "./observation-tag.js";
import {
  durableSubagent,
  knownChildren,
  featureResolver,
  FINAL_ONLY_AGENTS,
  SUBAGENT_OBSERVE_EVERY_TURNS,
  SUBAGENT_OBSERVE_TOKENS,
  type SubagentTag,
} from "./subagent-tag.js";
import { defineTypedTool } from "./typed-tool.js";
import { WorkClient } from "./work-client.js";
import { drainInbox, kbLockFile, listParked, readEntryMarkdown, readLedger, resolveAliasedEntry, type ParkedItem } from "@wolfpack/kb-curate/librarian";
import type { ParsedContribution, KbRoots } from "@wolfpack/kb-core";
import { dailyPassDue, markDailyPass, readFocus, readStamps, stampMessage, threadOfConversation, type PassTrigger, type StampedFocus } from "@wolfpack/memory";
import { runSessionPromotePass, wolfWorkIdentity } from "@wolfpack/wolfd/memory";
import { V1ClientError } from "@wolfpack/client";
import { ledgerFile, vectorsDir, workLedgerFile } from "@wolfpack/kb-core";
import { STAGE_PHASES, roleOfWorkKind } from "@wolfpack/kb-core";
import {
  DEFAULT_CONSOLIDATION,
  resolveMemorySettings,
  DEFAULT_CONSOLIDATION_INTERVAL_MS,
  parseConsolidationInterval,
  effectiveConsolidationInterval,
  assertLibrarianSandboxed,
  assertSandboxed,
  resolveDefaultDomain,
  createEngine,
  engineSteps,
  loadModelTable,
  type Engine,
  type EngineConfig,
  type ModelTable,
} from "@wolfpack/engine";

// ─── Config ────────────────────────────────────────────────────────────────

export interface MemoryConfig {
  /** Explicit off switch. Memory is also off unless `sandbox` or `live` is set (see {@link memoryGate}). */
  enabled?: boolean;
  /** `memory.live: true` in wolf.yaml: durable memory may write the LIVE den / KB_OPS / Work API. */
  live?: boolean;
  /** @internal test seam: timer period in ms, instead of `consolidation.interval`. */
  intervalMs?: number;
  /** @internal test seam: replaces the lazily-built model engine (the established `engine.call` stub). */
  engine?: Engine;
  /** Longest a durable compaction waits for the pre-compaction capture (default 45000 ms); the capture then finishes in the background. */
  compactFlushTimeoutMs?: number;
  /** Minimum text length to trigger observation (default: 100) */
  minTextLength?: number;
  /** Consolidation settings */
  consolidation?: {
    trigger?: "threshold" | "timer" | "hybrid" | "manual";
    /** Pool tokens at which consolidation runs (default 20000, pi's value). */
    threshold?: number;
    /** Pool tokens left in the pool by a consolidation (default 10000, pi's value). */
    poolTarget?: number;
    /** Session topics sent to the model per consolidation (default 40); older ones move to evicted/. */
    maxTopics?: number;
    /** Longest a consolidation work drain may run (default 360000 ms). */
    timeoutMs?: number;
    interval?: string;
  };
  /** @internal test seam: wait before the one automatic retry of a failed auto-consolidation (default 30000 ms). */
  retryDelayMs?: number;
  /** `memory.defaultDomain` in wolf.yaml: domain for observations the observer leaves untagged (default: first of `domains`). */
  defaultDomain?: string;
  /** `memory.subagentMemory: "on"` in wolf.yaml: subagents record their own observations, so the orchestrator's observer skips subagent traffic (default "off"). */
  subagentMemory?: "on" | "off";
  /** `memory.generalToDen` in wolf.yaml: observations flagged `general` skip the work tag (origin only) and go to the den. Default off. */
  generalToDen?: boolean;
  /** `memory.workLog` in wolf.yaml: `append` (default when absent: work observations are appended to the task's or feature's own log, batched) or `fold` (rewrite the Record). */
  workLog?: "fold" | "append";
  /** Librarian mode - enables KB inbox tools (read-only for now) */
  librarian?: boolean;
}

// ─── Gate ──────────────────────────────────────────────────────────────────

interface MemoryGate {
  enabled: boolean;
  /** One line saying why memory is off (or in which mode it runs). */
  reason: string;
}

/**
 * Fail-closed gate for durable memory. It starts only when the wolf is sandboxed (`sandbox:` in wolf.yaml,
 * normalized to `{root}`) or has `memory.live: true`; nothing sets `live` until cutover. In a sandbox it also
 * proves the den and env (incl. a loopback WORK_ENDPOINT) really point into the dev root, and throws if not (a
 * misconfigured sandbox must not boot). `context.env` wins over process.env everywhere in this extension.
 */
function memoryGate(config: MemoryConfig, context: ExtensionContext): MemoryGate {
  const env = context.env ?? process.env;
  const sandbox = (context.wolfConfig as { sandbox?: unknown }).sandbox;
  if (sandbox) {
    const root = typeof sandbox === "object" ? (sandbox as { root?: unknown }).root : undefined;
    if (typeof root !== "string") throw new Error("sandbox: wolf.yaml sandbox has no resolved dev root; refusing to start memory");
    assertSandboxed(root, {
      den: context.wolfDen,
      kbOps: env.KB_OPS,
      kbDenLocal: env.KB_DEN_LOCAL ?? join(context.wolfDen, "kb"),
      kbBase: env.KB_BASE,
      workEndpoint: env.WORK_ENDPOINT,
    });
    // KB_BASE is the sandbox's KB copy when the snapshot has one (asserted above), else the ambient live KB, read-only
    // here. The librarian sweep is the only writer here (the reorg, retire and split-fat tools are removed), so librarian mode is
    // allowed ONLY on a KB copy with every path the librarian writes (sweep lock, vectors, ledgers) inside the root.
    if (config.librarian) {
      const denLocal = env.KB_DEN_LOCAL ?? join(context.wolfDen, "kb");
      const roots = { kbBase: env.KB_BASE ?? "", opsRoot: env.KB_OPS ?? "", denLocal };
      assertLibrarianSandboxed(root, {
        kbBase: env.KB_BASE,
        kbOps: env.KB_OPS,
        denLocal,
        extra: { sweepLock: kbLockFile(roots), vectors: vectorsDir(roots), kbLedger: ledgerFile(roots), workLedger: workLedgerFile(roots) },
      });
    }
    return { enabled: config.enabled !== false, reason: config.enabled === false ? "disabled by memory.enabled: false" : `sandbox (${root})` };
  }
  if (config.enabled === false) return { enabled: false, reason: "disabled by memory.enabled: false" };
  if (config.live === true) return { enabled: true, reason: "live (memory.live: true)" };
  return { enabled: false, reason: "durable memory is off: set `sandbox: true` or `memory.live: true` in wolf.yaml to start it" };
}

// ─── Helpers ───────────────────────────────────────────────────────────────

/** Waits between polls for the reported response to be committed (then the hook's copy is used): ~1s in all. */
const COMMIT_WAITS_MS = [10, 20, 40, 80, 160, 160, 160, 160, 160];

/** Pi's defaults (the former pi memory extension). */
const DEFAULT_CONSOLIDATE_AT = DEFAULT_CONSOLIDATION.threshold;
const DEFAULT_POOL_TARGET = DEFAULT_CONSOLIDATION.poolTarget;

// ─── Watermarks ────────────────────────────────────────────────────────────

/**
 * Per-conversation observer position, `<den>/.memory/watermarks/<conversationId>.json`.
 *
 * `lastEntryId` is the newest committed entry already observed, advanced after each pooled chunk. afterResponse fires
 * before the response it reports is committed, so the observer may read that response from the hook itself; `tail`
 * fingerprints it and `tailAfter` is the entry position it was observed at. Its committed twin is the first entry after
 * `tailAfter`; when it shows up it is skipped instead of observed twice.
 */
export interface Watermark {
  lastEntryId: number;
  tail?: string;
  tailAfter?: number;
}

const watermarkFile = (den: string, conversationId: number) => join(den, ".memory", "watermarks", `${conversationId}.json`);

/** `undefined` when this conversation has never been observed (no file). */
async function readWatermark(den: string, conversationId: number): Promise<Watermark | undefined> {
  try {
    const w = JSON.parse(await readFile(watermarkFile(den, conversationId), "utf-8")) as Watermark;
    if (typeof w.lastEntryId === "number") return w;
  } catch {
    /* none yet */
  }
  return undefined;
}

/**
 * Start from now: with no watermark, everything before the current turn's first user message is skipped (no backfill
 * of history from before the observer ran). A brand-new conversation's only user message is its first, so it is
 * captured whole; a fork's own entries start at the fork point.
 */
export function seedWatermark(committed: ConversationMessage[]): Watermark {
  for (let i = committed.length - 1; i >= 0; i--) {
    if (committed[i].message.role === "user") return { lastEntryId: committed[i].entryId - 1 };
  }
  // No user message among the conversation's own entries (a fork continuing mid-turn): they are all new.
  return { lastEntryId: 0 };
}

/** Chunk id -> the entry watermark it covers. A `:current` chunk (the hook's uncommitted copy) covers its prefix. */
export const chunkEntryId = (id: string): number => Number(id.split(":")[0]);

async function writeWatermark(den: string, conversationId: number, w: Watermark): Promise<void> {
  const file = watermarkFile(den, conversationId);
  await mkdir(join(den, ".memory", "watermarks"), { recursive: true });
  await writeFile(`${file}.tmp`, JSON.stringify(w));
  await rename(`${file}.tmp`, file);
}

type Block = { type?: string; text?: string; name?: string; arguments?: unknown };

/** Identity of an assistant response across its two forms (hook message, committed entry). Thinking is ignored. */
function fingerprint(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return (content as Block[])
    .map((b) => (b.type === "text" ? `t:${b.text}` : b.type === "toolCall" ? `c:${b.name}:${JSON.stringify(b.arguments ?? {})}` : ""))
    .filter(Boolean)
    .join("\n");
}

/**
 * The text the observer reads for one afterResponse: the conversation's own messages past the watermark, via pi's
 * chunk serializer (user / assistant / tool results, tools opted in).
 *
 * afterResponse fires before the response it reports is committed, so right then `committed` may not hold it yet.
 * Returns undefined while it is missing and `settled` is false (the caller retries). Once settled, a response that
 * still isn't committed is observed from the hook's own copy and fingerprinted in `tail`/`tailAfter`, so that when it
 * is committed later it is skipped instead of observed twice. Only the entry directly after `tailAfter` can be that
 * twin: a user message in between means the observed response never committed (aborted), and a later identical reply
 * is new.
 */
/** Crawl run chatter (progress, release previews, stop notes) is operational, not memory: kept out of observer chunks. */
const CRAWL_CHATTER = new Set(["crawl_run", "crawl_status", "crawl_stop", "crawl_release"]);

/** The message without crawl run/status/stop/release calls and results; undefined when nothing is left of it. */
function withoutCrawlChatter(m: ConversationMessage["message"]): ConversationMessage["message"] | undefined {
  const msg = m as { role: string; toolName?: string; content?: unknown };
  // A user message that superseded pending cards carries wolfd's note at its head: memory records what the user said.
  if (msg.role === "user" && typeof msg.content === "string") {
    const text = stripSupersededNotes(msg.content);
    if (text !== msg.content) return { ...m, content: text } as ConversationMessage["message"];
  } else if (msg.role === "user" && Array.isArray(msg.content)) {
    const blocks = msg.content as { type?: string; text?: string }[];
    const first = blocks.findIndex((b) => b.type === "text" && typeof b.text === "string");
    if (first >= 0) {
      const text = stripSupersededNotes(blocks[first].text!);
      if (text !== blocks[first].text) return { ...m, content: blocks.map((b, i) => (i === first ? { ...b, text } : b)) } as ConversationMessage["message"];
    }
  }
  if (msg.role === "user" && typeof msg.content === "string" && /^The user answered your (crawl_run|crawl_release) question/.test(msg.content))
    return undefined;
  if (msg.role === "toolResult" && msg.toolName && CRAWL_CHATTER.has(msg.toolName)) return undefined;
  if (msg.role === "assistant" && Array.isArray(msg.content)) {
    const kept = (msg.content as { type?: string; name?: string }[]).filter((b) => !(b.type === "toolCall" && b.name && CRAWL_CHATTER.has(b.name)));
    if (kept.length === msg.content.length) return m;
    return kept.length ? ({ ...m, content: kept } as ConversationMessage["message"]) : undefined;
  }
  return m;
}

/** An observer chunk with the one focus its entries carry (stamped at write; null: none). */
export type ObserverChunk = { id: string; text: string; tokenCount: number; focus: StampedFocus | null };

export function newObserverChunks(
  committed: ConversationMessage[],
  current: AssistantMessage,
  watermark: Watermark,
  settled: boolean,
  excludeSubagentTraffic = false,
  stampOf?: (entryId: number) => StampedFocus | null,
  /** While a thread's stamps are held: observation stops before the first entry this says is unstamped (its watermark stays there). */
  isStamped?: (entryId: number) => boolean,
): { chunks: ObserverChunk[]; next: Watermark } | undefined {
  let rest = committed;
  if (watermark.tail && watermark.tailAfter !== undefined) {
    const first = rest[0];
    if (first && first.entryId > watermark.tailAfter && first.message.role === "assistant" && fingerprint(first.message.content) === watermark.tail) {
      rest = rest.slice(1);
    }
  }
  let lastEntryId = committed.length ? committed[committed.length - 1].entryId : watermark.lastEntryId;
  let heldAt: number | undefined;
  if (isStamped) {
    const cut = rest.findIndex((m) => !isStamped(m.entryId));
    if (cut >= 0) {
      heldAt = rest[cut].entryId;
      lastEntryId = cut > 0 ? rest[cut - 1].entryId : watermark.lastEntryId;
      rest = rest.slice(0, cut);
    }
  }
  const entries: Array<{ type: string; id: string; message: ConversationMessage["message"] }> = rest.flatMap((m) => {
    const message = withoutCrawlChatter(m.message);
    return message ? [{ type: "message", id: String(m.entryId), message }] : [];
  });
  // One chunk list per focus run: a chunk never spans a focus change, and carries the focus its entries were stamped
  // with (unstamped = none). The hook's own uncommitted copy (`<n>:current`) takes the stamp of entry n.
  const chunk = (): ObserverChunk[] => {
    const serialized = serializeBranchEntries(entries, { tools: true, excludeSubagentTraffic });
    const runs: Array<{ focus: StampedFocus | null; items: typeof serialized }> = [];
    for (const e of serialized) {
      const focus = stampOf ? stampOf(chunkEntryId(e.id)) : null;
      const run = runs[runs.length - 1];
      if (run && JSON.stringify(run.focus) === JSON.stringify(focus)) run.items.push(e);
      else runs.push({ focus, items: [e] });
    }
    return runs.flatMap((r) => chunkSerialized(r.items).map((c) => ({ ...c, focus: r.focus })));
  };

  // Held and cut: only the stamped part is observed; the response (or anything after the cut) waits for the release.
  if (heldAt !== undefined) return { chunks: chunk(), next: { lastEntryId } };

  const fp = fingerprint(current.content);
  // Any unobserved assistant entry may be the reported response: when the observer lags (a tool round runs on while
  // it polls) the reported call is no longer the latest assistant entry. A false match is harmless: nothing is
  // dropped, the watermark only ever advances to committed entries and the real response is read once it commits.
  const isCommitted = fp === "" || rest.some((m) => m.message.role === "assistant" && fingerprint(m.message.content) === fp);
  if (isCommitted) return { chunks: chunk(), next: { lastEntryId } };
  if (!settled) return undefined;
  const unsettled = withoutCrawlChatter({ role: "assistant", content: current.content } as ConversationMessage["message"]);
  if (unsettled) entries.push({ type: "message", id: `${lastEntryId}:current`, message: unsettled });
  return { chunks: chunk(), next: { lastEntryId, tail: fp, tailAfter: lastEntryId } };
}

/** The feature a conversation is the thread of (wolfd's registry `<den>/wolfd/threads.json`), or undefined for home and free-standing threads. */
function featureThreadOf(wolfDen: string, conversationId: number): string | undefined {
  let text: string;
  try {
    text = readFileSync(join(wolfDen, "wolfd", "threads.json"), "utf8");
  } catch {
    return undefined; // no registry yet: home only
  }
  try {
    const reg = JSON.parse(text) as { threads?: Array<Record<string, unknown>> };
    const t = reg.threads?.find((x) => x.kind === "feature" && String(x.conversationId) === String(conversationId));
    return typeof t?.workItemId === "string" && t.workItemId ? t.workItemId : undefined;
  } catch (err) {
    console.warn(`[memory] threads.json unreadable, feature thread tag skipped: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
}

/** A full work id (shape of the KB schema: work-<domain>-<7 alphanumerics>). */
const NAMED_WORK_ID = /(?<![A-Za-z0-9-])work-[a-z0-9]+-[0-9A-Za-z]{7}(?![A-Za-z0-9-])/g;

/** Prose only: fenced code, inline code, URLs and path-like tokens (anything with a `/`) removed. */
const proseOnly = (s: string): string =>
  s
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/[A-Za-z][A-Za-z0-9+.-]*:\/\/\S+/g, " ")
    .replace(/\S*\/\S*/g, " ");

/** Phases in which an item still takes new talk (read from the stage table, not stage names); a done, closed or waiting item counts as unknown. */
const TALK_PHASES = new Set(["open", "ready", "active"]);
const NAMED_HIT_TTL_MS = 5 * 60_000;
const NAMED_MISS_TTL_MS = 30_000;
const NAMED_LOOKUP_TIMEOUT_MS = 2000;

/** A bound task (work + its feature), or a feature alone (a feature thread with no task bound). */
type PoolTag = { taskId?: string; featureId?: string };

/**
 * Append observations to the pool. While a task is bound they are stamped
 * `work: <task id>`: they feed that item's Record, not the den. `bound` is one tag for every line, or one per line.
 */
async function writeToPool(
  wolfDen: string,
  observations: RawObservation[],
  boundArg: PoolTag | null | Array<PoolTag | null> = null,
  defaultDomain?: string,
  generalToDen = false,
  poolLock = false,
  thread?: number,
  focus: StampedFocus | null = null,
): Promise<void> {
  if (observations.length === 0) return;
  const poolDir = join(wolfDen, ".memory", "pool");
  await mkdir(poolDir, { recursive: true });
  const poolFile = join(poolDir, "observations.jsonl");
  const timestamp = new Date().toISOString();
  const lines = observations.map((obs, i) => {
    const bound = Array.isArray(boundArg) ? (boundArg[i] ?? null) : boundArg;
    return (
      JSON.stringify({
        ...obs,
        general: undefined, // routing flag only; the pool line carries origin instead
        // Stamped at observe time (as pi's orchestrator does), so consolidation never has to guess a domain.
        ...(defaultDomain ? { domain: obs.domain || defaultDomain } : {}),
        recordedAt: timestamp,
        // The focus stamped on the source messages at write (never the focus now); absent when they carried none.
        ...(focus ? { focus } : {}),
        // The conversation it was observed in: the promote pass groups a topic's sources by it. Not part of the observation id.
        ...(thread !== undefined ? { thread: String(thread) } : {}),
        ...(bound
          ? (() => {
              const ids = { ...(bound.taskId ? { work: bound.taskId } : {}), ...(bound.featureId ? { feature: bound.featureId } : {}) };
              return generalToDen && obs.general === true ? { origin: ids } : ids;
            })()
          : {}),
      }) + "\n"
    );
  });
  // The lock exists for subagents writing the parent's pool (memory.subagentMemory: on); off, a plain append as at the base.
  if (poolLock) await withPoolLock(wolfDen, () => appendFile(poolFile, lines.join("")));
  else await appendFile(poolFile, lines.join(""));
}

// ─── Focus stamps ──────────────────────────────────────────────────────────

/** Entry ids repeat across the conversations of one thread (forks), so a stamp key carries the conversation. */
const stampKey = (conversationId: number, entryId: number) => `${conversationId}:${entryId}`;

/** The thread a conversation's stamps live under: the thread of its lineage root (the one its focus is stored at). */
async function stampThread(ctx: HookContext): Promise<string> {
  const { root } = await resolveBindingRoot(ctx);
  return threadOfConversation(ctx.wolfDen, root);
}

/**
 * Stamp every committed entry past the observer watermark that has no stamp yet with the thread's CURRENT focus.
 * The extension has no per-message hook (only afterResponse and beforeCompact), so this runs at the very top of
 * afterResponse, outside the observer queue and before any observer call. That equals stamp-at-write: focus only
 * changes between turns (the switch card, answered by the user), so a message written in a turn carries the focus
 * the thread had when the next hook fires, unless the switch lands before this runs; the observer never decides.
 * First stamp per entry wins, so repeat runs are free. Task-owned conversations (subagents) are never stamped.
 */
async function stampNewEntries(ctx: HookContext, opts: { ignoreHold?: boolean } = {}): Promise<void> {
  const reads = ctx.conversation;
  if (!reads) return;
  const { root, readOnly } = await resolveBindingRoot(ctx);
  if (readOnly) return;
  const thread = threadOfConversation(ctx.wolfDen, root);
  threadCtxs.set(`${ctx.wolfDen}\0${thread}`, ctx);
  // A pending switch card holds the thread's stamps: notes sent meanwhile take the focus the answer settles (Yes: new, Stay: old).
  if (!opts.ignoreHold && isHeld(`${ctx.wolfDen}\0${thread}`)) return;
  const focus = readFocus(ctx.wolfDen, thread);
  const watermark = await readWatermark(ctx.wolfDen, ctx.conversationId);
  const committed = await reads.messagesSince(watermark ? watermark.lastEntryId : 0);
  // No watermark yet: the observer starts from the current turn, so older history is never stamped.
  const from = watermark ? watermark.lastEntryId : seedWatermark(committed).lastEntryId;
  for (const m of committed) {
    if (m.entryId > from) stampMessage(ctx.wolfDen, thread, stampKey(ctx.conversationId, m.entryId), focus);
  }
}

/** Threads whose stamping waits for a pending switch card (key `<den>\0<thread>`); set and cleared by wolfd through MemoryActions.holdStamps. */
const heldStamps = new Map<string, number>();
/** A switch card nobody answers must not stall observation for ever: after this long the hold releases itself and stamps use the current focus. */
const HOLD_MAX_AGE_MS = 30 * 60_000;
function isHeld(key: string): boolean {
  const since = heldStamps.get(key);
  if (since === undefined) return false;
  if (Date.now() - since <= HOLD_MAX_AGE_MS) return true;
  heldStamps.delete(key);
  console.log(`[memory] stamp hold on ${key.split("\0")[1]} released after ${HOLD_MAX_AGE_MS / 60_000} min without an answer; stamping with the current focus`);
  return false;
}
/** The last hook context seen per thread: how wolfd's stampThread / flushThread reach a thread's conversation in process. */
const threadCtxs = new Map<string, HookContext>();

/** The pool's raw lines (append order); [] when absent or unreadable. */
async function readPoolLines(wolfDen: string): Promise<string[]> {
  try {
    return (await readFile(join(wolfDen, ".memory", "pool", "observations.jsonl"), "utf-8")).split("\n").filter((l) => l.trim());
  } catch {
    return [];
  }
}

/** Dens whose consolidation timer is owned by an extension instance: one timer per den (see startTimer). */
const timerOwners = new Map<string, symbol>();

async function getPoolStats(wolfDen: string): Promise<{ count: number; tokens: number }> {
  const poolFile = join(wolfDen, ".memory", "pool", "observations.jsonl");
  if (!existsSync(poolFile)) return { count: 0, tokens: 0 };
  try {
    const content = await readFile(poolFile, "utf-8");
    const lines = content.split("\n").filter((l) => l.trim());
    const tokens = Math.ceil(content.length / 4);
    return { count: lines.length, tokens };
  } catch {
    return { count: 0, tokens: 0 };
  }
}

// ─── Extension Factory ─────────────────────────────────────────────────────

export default function createMemoryExtension(config: MemoryConfig, context: ExtensionContext): ReturnType<typeof defineExtension> {
  const { wolfDen, wolfName, domains } = context;
  const { minTextLength = 100, consolidation } = config;

  // Fail closed before anything touches the den (reconcileDen below writes to it).
  const gate = memoryGate(config, context);
  console.log(`[memory] ${gate.enabled ? "starting: " : "inert: "}${gate.reason}`);
  if (!gate.enabled) return defineExtension({ name: "wolfpack-memory", runtimes: ["pi-durable"] });

  sweepStaleMarkers(wolfDen);
  const defaultDomain = resolveDefaultDomain(config.defaultDomain, domains);
  // Per-observation classification, as pi: built once, only when there is a choice to make.
  const domainKbBase = (context.env ?? process.env).KB_BASE;
  const domainContext = domains.length > 1 ? buildDomainContext(domains, domainKbBase) : "";
  if (domains.length > 1) {
    console.log(
      domainKbBase
        ? `[memory] domain context built for ${domains.length} domains (KB_BASE ${domainKbBase})`
        : `[memory] warning: ${domains.length} domains but no KB_BASE; the observer classifies without domain descriptions`,
    );
  }

  const settings = resolveMemorySettings({ memory: config });
  const consolidationThreshold = settings.threshold.value;
  const poolTarget = settings.poolTarget.value;
  const consolidationTrigger = settings.trigger.value;
  // A bad interval string warns once and falls back to 4h; it never stops the wolf starting.
  const intervalText = settings.interval.value;
  const parsedMs = parseConsolidationInterval(intervalText);
  if (parsedMs === undefined && (consolidationTrigger === "timer" || consolidationTrigger === "hybrid")) {
    console.warn(`[memory] invalid memory.consolidation.interval "${intervalText}": using ${effectiveConsolidationInterval(undefined)}`);
  }
  const timerMs = config.intervalMs ?? parsedMs ?? DEFAULT_CONSOLIDATION_INTERVAL_MS;

  // Which tier each memory step uses (fixed map, STEP_TIERS in @wolfpack/engine; wolf.yaml `tiers:` overrides apply):
  //   fast : classify (observer), contradict, classifyToSection, matchSubject, confirmSubject, sectionSummary, labelSection, splitSection
  //   smart: consolidate, distill, workRecord (Record rewrite), produce
  // The table is context.modelTable when the host resolved one (wolfd: models file + tiers overrides), else loaded from env.
  // Models come from the wolf's resolved table (the harness points
  // WOLFPACK_MODELS_FILE at the shipped models.json before loading us).
  // Loaded lazily so a broken table surfaces as a tool error, not a crash.
  let table: ModelTable | null = null;
  function getTable(): ModelTable {
    if (!table) table = context.modelTable ?? loadModelTable({ env: context.env ?? process.env }).table;
    return table;
  }
  function apiKeyFor(t: ModelTable): string | undefined {
    return t.tiers.smart.provider === "anthropic" ? (context.env ?? process.env).ANTHROPIC_API_KEY : undefined;
  }
  /** Engine on the table's models/transport. */
  function makeEngine(): Engine {
    const t = getTable();
    const steps: NonNullable<EngineConfig["steps"]> = engineSteps(t);
    const apiKey = apiKeyFor(t);
    return createEngine({
      provider: t.tiers.smart.provider,
      ...(apiKey ? { apiKey } : {}),
      defaultModel: t.tiers.smart.model,
      steps,
    });
  }

  // Lazy-init engine
  let engine: Engine | null = null;
  function getEngine(): Engine {
    if (engine) return engine;
    const built = config.engine ?? makeEngine();
    // An engine built before the key was saved (the console's first-run key screen) must not be kept: it would never see the key.
    const t = getTable();
    if (config.engine || t.tiers.smart.provider !== "anthropic" || apiKeyFor(t)) engine = built;
    return built;
  }

  // Record store from context.env when given (sandbox): never falls back to process.env.WORK_ENDPOINT.
  function recordStore(): HttpWorkRecordStore | undefined {
    if (!context.env) return undefined; // consolidatePool then reads the process env, as before
    const w = wolfWorkIdentity(context.env, context.wolfName);
    return new HttpWorkRecordStore(w.endpoint, w.token, undefined, w.wolf);
  }

  // KB roots from env
  const kbBase = (context.env ?? process.env).KB_BASE;
  const kbOps = (context.env ?? process.env).KB_OPS;
  const kbRoots: KbRoots | null =
    kbBase && kbOps
      ? {
          kbBase,
          opsRoot: kbOps,
          denLocal: join(wolfDen, "kb"),
        }
      : null;

  // Librarian mode
  const isLibrarian = config.librarian === true;

  // Archive den topics the librarian has absorbed (receipt-driven, silent). Daemon
  // wolves only do this at startup; between restarts renderDenContext still
  // hides absorbed topics, so wolf_memory stays lean either way.
  try {
    reconcileDen(wolfDen, kbRoots ?? undefined, wolfName);
  } catch {
    /* never block startup */
  }

  // ─── Observer ──────────────────────────────────────────────────────────────
  const observing = new Map<number, Promise<void>>();
  let warnedNoReads = false;
  let warnedNoKey = false;
  /**
   * The Anthropic SDK's own error when it has neither apiKey nor authToken (it also reads process.env itself, so we never
   * guess from env: only the SDK knows). Matched by its message; nothing else in the engine throws this text.
   * The desktop app can run with no key yet: one log line, the watermark stays put (it only advances after a successful
   * observation), so a key added later catches up on the backlog.
   */
  function swallowNoKey(err: unknown): boolean {
    if (!(err instanceof Error) || !/Could not resolve authentication method/.test(err.message)) return false;
    if (!warnedNoKey) {
      warnedNoKey = true;
      console.warn(
        process.env.WOLFPACK_SINGLE_MAC === "1"
          ? "[memory] No Anthropic API key: not observing until one is added (Pack → Keys)"
          : "[memory] No Anthropic API key: not observing until one is added.",
      );
    }
    return true;
  }
  // The work client of this wolf: context.env when given (sandbox), else the process env; per-wolf token → no X-Wolf (decision 0043).
  const hubClient = (): WorkClient => {
    const w = wolfWorkIdentity(context.env ?? process.env, wolfName);
    return new WorkClient(w.endpoint, w.token, undefined, undefined, w.wolf);
  };

  let consolidating: Promise<void> | null = null;
  const mem = memoryEmitter(wolfDen, wolfName, defaultDomain);
  // Subagent memory: responses seen since a subagent conversation last observed, and the cached task → feature lookup.
  const subTurns = new Map<number, number>();
  const featureOf = featureResolver(() => hubClient());
  // Unbound talk that names one open work item of the observation's domain: id -> tag, resolved through the Work API.
  // Hits are cached 5 min, failures (hub unreachable, timeout, unknown or done item) 30 s; a lookup never throws.
  const namedCache = new Map<string, { tag: PoolTag | null; until: number }>();
  const namedClient = () => hubClient();
  async function lookupNamed(id: string): Promise<PoolTag | null> {
    const hit = namedCache.get(id);
    if (hit && hit.until > Date.now()) return hit.tag;
    let tag: PoolTag | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const item = await Promise.race([
        namedClient().get(id),
        new Promise<never>((_, rej) => {
          timer = setTimeout(() => rej(new Error("lookup timed out")), NAMED_LOOKUP_TIMEOUT_MS);
        }),
      ]);
      const partOf = typeof item.partOf === "string" && item.partOf ? item.partOf : undefined;
      const role = roleOfWorkKind(String(item.kind));
      if ((item as { archived?: boolean }).archived || !TALK_PHASES.has(STAGE_PHASES[String(item.stage)] ?? "")) tag = null;
      else if (role === "deliverable") tag = { featureId: id };
      else if (role === "unit") tag = { taskId: id, ...(partOf ? { featureId: partOf } : {}) };
    } catch {
      tag = null;
    } finally {
      if (timer) clearTimeout(timer);
    }
    namedCache.set(id, { tag, until: Date.now() + (tag ? NAMED_HIT_TTL_MS : NAMED_MISS_TTL_MS) });
    return tag;
  }
  async function namedTags<T extends { content: string; general?: boolean; domain?: string }>(obs: T[]): Promise<Array<PoolTag | null>> {
    const out: Array<PoolTag | null> = [];
    for (const o of obs) {
      if (config.generalToDen === true && o.general === true) {
        out.push(null);
        continue;
      }
      const ids = [...new Set(proseOnly(o.content).match(NAMED_WORK_ID) ?? [])];
      if (ids.length === 0) {
        // A subagent's report narrated here inherits that subagent's task (registry names and tasks, feature looked up).
        const kids = knownChildren(wolfDen);
        const hit = subagentReportTag(o.content, kids, () => undefined);
        if (hit) {
          const f = await featureOf(hit.taskId);
          out.push({ taskId: hit.taskId, ...(f ? { featureId: f } : {}) });
        } else out.push(null);
        continue;
      }
      // Only items of the observation's own domain (the id carries it): no lookup for another domain's id.
      const dom = o.domain || defaultDomain;
      if (ids.some((id) => id.split("-")[1] !== dom)) {
        out.push(null);
        continue;
      }
      if (ids.length === 1) {
        out.push(await lookupNamed(ids[0]));
        continue;
      }
      // Several items: their shared feature, else nothing (a failed lookup is null: never a guess).
      out.push(sharedFeature(await Promise.all(ids.map(lookupNamed))));
    }
    return out;
  }
  const subTag = async (sub: SubagentTag) => {
    const featureId = await featureOf(sub.taskId);
    return { taskId: sub.taskId, ...(featureId ? { featureId } : {}) };
  };

  /**
   * Observe what a conversation said since its watermark. Any conversation that is not task-owned captures (root or
   * fork); task-owned conversations (subagents) capture nothing. Unbound talk lands in the pool and consolidates to
   * den topics. The binding is the conversation's lineage binding, re-read each chunk.
   */
  async function observeConversation(
    message: AssistantMessage,
    ctx: HookContext,
    opts: { flush?: boolean; planning?: boolean; final?: boolean; anchor?: Promise<number | undefined> } = {},
  ): Promise<void> {
    if (!settings.observe.value) return; // memory.observe: false skips the observer (default true)
    const reads = ctx.conversation;
    if (!reads) {
      if (!warnedNoReads) {
        warnedNoReads = true;
        console.warn("[memory] observer inactive: hook has no conversation reader (host did not attachConversationReader)");
      }
      return;
    }
    const cls = await reads.classify();
    if (!cls) return;
    // Task-owned conversations (subagents) capture nothing, unless memory.subagentMemory is on and the child is an
    // observing agent with a task: then it runs the observer only, tagged with that task (never binds, never consolidates).
    let sub: SubagentTag | null = null;
    if (cls.kind === "task") {
      if (config.subagentMemory !== "on") return;
      sub = durableSubagent(ctx.wolfDen, ctx.conversationId);
      if (!sub) return;
    }
    if (sub && FINAL_ONLY_AGENTS.has(sub.agent)) {
      // Final-report-only: one observe call on the last assistant message, when the run ends.
      if (!opts.final) return;
      const text = message.content
        .flatMap((b) => (b.type === "text" ? [b.text] : []))
        .join("\n")
        .trim();
      if (!text) return;
      const result = await observe({
        engine: getEngine(),
        chunkText: `[assistant]\n${text}`,
        mode: "conversation",
        domainContext: domainContext || undefined,
        generalFlag: config.generalToDen === true,
      });
      if (result.observations.length > 0) {
        const bound = await subTag(sub);
        await writeToPool(
          ctx.wolfDen,
          result.observations,
          bound,
          defaultDomain,
          config.generalToDen === true,
          config.subagentMemory === "on",
          ctx.conversationId,
        );
        mem.observed(result.observations, bound, ctx.conversationId);
      }
      return;
    }
    // A crawl interview/plan is in progress here: reading source files must not reach the den (pi's crawlPlanMode).
    // `opts.planning` is the state when the hook fired: runs are queued and may execute after planning has ended.
    const mode = crawlMode.status(ctx.wolfDen, ctx.conversationId); // one stat per response when nothing is planning
    if (opts.planning || mode === "planning") return;
    if (mode === "reseed" && crawlMode.takeReseed(ctx.wolfDen, ctx.conversationId)) {
      // Planning just ended: everything committed so far is planning chatter (and this run's own message may be part
      // of it); skip it all and observe from the next response on.
      // Stop at this run's own response: runs queue, so newer entries (the user's next turn) may already be committed
      // and belong to the conversation after planning. When the response never commits it falls back to the anchor (the
      // newest entry when the hook fired), never later: turns committed since then were not seen.
      // Match by position: the first same-text assistant entry newer than `opts.anchor` (the newest entry when the hook
      // fired, before this response committed), so earlier or later identical replies are never taken. An empty
      // fingerprint (no text/tool-call content) or a missing anchor matches nothing and falls back to the newest entry
      // (no anchor to bound it).
      const fp = fingerprint(message.content);
      const anchor = fp ? await opts.anchor : undefined;
      let upTo: number | undefined;
      for (let attempt = 0; upTo === undefined; attempt++) {
        const committed = await reads.messagesSince(0);
        const own =
          anchor === undefined
            ? undefined
            : committed.find((c) => c.entryId > anchor && c.message.role === "assistant" && fingerprint(c.message.content) === fp);
        if (own) upTo = own.entryId;
        else if (anchor === undefined) upTo = committed.reduce((m, c) => Math.max(m, c.entryId), 0);
        else if (attempt >= COMMIT_WAITS_MS.length) upTo = anchor;
        else await new Promise((r) => setTimeout(r, COMMIT_WAITS_MS[attempt]));
      }
      await writeWatermark(ctx.wolfDen, ctx.conversationId, { lastEntryId: upTo });
      return;
    }

    let watermark = await readWatermark(ctx.wolfDen, ctx.conversationId);
    if (!watermark) {
      watermark = seedWatermark(await reads.messagesSince(0));
      await writeWatermark(ctx.wolfDen, ctx.conversationId, watermark);
    }
    let stamps = sub ? new Map<string, StampedFocus | null>() : readStamps(ctx.wolfDen, await stampThread(ctx));
    const held = !sub && isHeld(`${ctx.wolfDen}\0${await stampThread(ctx)}`);
    const stampLookup = (entryId: number) => stamps.get(stampKey(ctx.conversationId, entryId)) ?? null;
    let planned: ReturnType<typeof newObserverChunks>;
    for (let attempt = 0; !planned; attempt++) {
      if (attempt === 0) await new Promise((r) => setImmediate(r));
      const committed = await reads.messagesSince(watermark.lastEntryId);
      planned = newObserverChunks(
        committed,
        message,
        watermark,
        attempt >= COMMIT_WAITS_MS.length,
        !sub && config.subagentMemory === "on",
        sub ? undefined : stampLookup,
        held ? (id) => stamps.has(stampKey(ctx.conversationId, id)) : undefined,
      );
      if (!planned) await new Promise((r) => setTimeout(r, COMMIT_WAITS_MS[attempt]));
    }
    if (!sub && !held) {
      // The reported response (and anything else that committed while we waited) was not there when the hook stamped:
      // stamp it with the thread's current focus now, then plan again from the same committed log.
      await stampNewEntries(ctx);
      stamps = readStamps(ctx.wolfDen, await stampThread(ctx));
      planned =
        newObserverChunks(await reads.messagesSince(watermark.lastEntryId), message, watermark, true, config.subagentMemory === "on", stampLookup) ?? planned;
    }
    // Planning may have begun (or begun and ended) while we waited for the response to commit. Whatever is pending
    // (planning, or its re-seed) means the chunks may hold planning turns; the re-seed happens on the next run.
    if (mode !== undefined || crawlMode.pending(ctx.wolfDen, ctx.conversationId)) return;
    const { chunks, next } = planned;
    const newChars = chunks.reduce((n, c) => n + c.text.length, 0);
    if (!opts.flush && newChars < minTextLength) return; // keep accumulating
    if (sub && !opts.flush) {
      // A subagent observes about every 3 responses or ~1,500 new tokens, and once more when its run ends.
      const turns = (subTurns.get(ctx.conversationId) ?? 0) + 1;
      if (!opts.final && turns < SUBAGENT_OBSERVE_EVERY_TURNS && newChars < SUBAGENT_OBSERVE_TOKENS * 4) {
        subTurns.set(ctx.conversationId, turns);
        return;
      }
    }
    if (sub) subTurns.delete(ctx.conversationId);

    const eng = getEngine();
    let at = watermark.lastEntryId;
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      const result = await observe({
        engine: eng,
        chunkText: chunk.text,
        mode: "conversation",
        domainContext: domainContext || undefined,
        generalFlag: config.generalToDen === true,
      });
      if (result.observations.length > 0) {
        const bound = sub ? await subTag(sub) : await readBoundTask(ctx); // re-read every chunk, never cached
        // A feature thread with no task bound: the feature alone (a bound task still wins).
        const featureOnly = !bound && !sub ? featureThreadOf(ctx.wolfDen, ctx.conversationId) : undefined;
        const tag: PoolTag | null = bound ?? (featureOnly ? { featureId: featureOnly } : null);
        // Nothing bound: an observation naming exactly one open work item is tagged with it, line by line.
        const perLine: Array<PoolTag | null> = tag || sub ? result.observations.map(() => tag) : await namedTags(result.observations);
        await writeToPool(
          ctx.wolfDen,
          result.observations,
          perLine,
          defaultDomain,
          config.generalToDen === true,
          config.subagentMemory === "on",
          ctx.conversationId,
          sub ? null : chunk.focus,
        );
        // One event per run of equally tagged lines; a feature-only tag reports workId = the feature.
        for (let k = 0; k < result.observations.length;) {
          const t = perLine[k];
          let e = k + 1;
          while (e < result.observations.length && JSON.stringify(perLine[e]) === JSON.stringify(t)) e++;
          const reported = t ? { taskId: t.taskId ?? t.featureId!, ...(t.featureId ? { featureId: t.featureId } : {}) } : null;
          mem.observed(result.observations.slice(k, e), reported, ctx.conversationId);
          k = e;
        }
      }
      // Persist per chunk: a failure in a later chunk retries from here, not from the start.
      const last = i === chunks.length - 1;
      at = last ? next.lastEntryId : chunkEntryId(chunk.id);
      await writeWatermark(ctx.wolfDen, ctx.conversationId, last ? next : { lastEntryId: at });
    }

    if (sub) return; // a subagent never consolidates or promotes
    startTimer(ctx.conversation as Parameters<typeof startTimer>[0]);
    if (consolidationTrigger === "threshold" || consolidationTrigger === "hybrid") void maybeConsolidate(ctx);
  }

  /**
   * Before a durable conversation compacts: observe everything since its watermark, whatever its size, so nothing the
   * summary replaces goes uncaptured. Runs on the conversation's observer queue (after any in-flight observation).
   * Compaction waits at most `compactFlushTimeoutMs` (or until aborted): past that it proceeds and the capture keeps
   * running in the background. The messages are still in the log, and the watermark only advances per observed chunk.
   */
  async function flushBeforeCompact(ctx: HookContext, signal?: AbortSignal): Promise<void> {
    const run = queueFlush(ctx);
    const ms = config.compactFlushTimeoutMs ?? 45_000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const why = await Promise.race([
      run.then(() => "done" as const),
      new Promise<"timeout">((r) => {
        timer = setTimeout(() => r("timeout"), ms);
      }),
      new Promise<"aborted">((r) => {
        if (signal?.aborted) return r("aborted");
        onAbort = () => r("aborted");
        signal?.addEventListener("abort", onAbort, { once: true });
      }),
    ]);
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
    if (why !== "done")
      console.warn(
        `[memory] pre-compaction capture ${why === "timeout" ? `still running after ${ms}ms` : "aborted"}: compacting anyway; it finishes in the background`,
      );
  }

  function queueFlush(ctx: HookContext, opts: { ignoreHold?: boolean } = {}): Promise<void> {
    const prev = observing.get(ctx.conversationId) ?? Promise.resolve();
    // The flush reads everything from the committed log; no response is being reported, hence the empty `message`.
    // An empty content fingerprints as "" which newObserverChunks treats as already committed (nothing synthesized).
    const run = prev
      .then(() => stampNewEntries(ctx, opts).catch(() => undefined))
      .then(() => observeConversation({ content: [] } as unknown as AssistantMessage, ctx, { flush: true }))
      .catch((err) => {
        console.error("[memory] pre-compaction capture error:", err instanceof Error ? err.message : err);
      });
    observing.set(ctx.conversationId, run);
    void run.finally(() => {
      if (observing.get(ctx.conversationId) === run) observing.delete(ctx.conversationId);
    });
    return run;
  }

  // ─── Interval timer (trigger: timer | hybrid) ─────────────────────────────
  let timer: ReturnType<typeof setInterval> | undefined;
  const owner = Symbol(wolfDen);
  /** Set by lifecycle.stop: an instance stopped before the engine attached must never start a timer. */
  let stopped = false;
  /** Epoch ms of the next interval tick (null: no timer running). Exposed to the plan route through MemoryActions. */
  let nextTimerAt: number | null = null;
  /** Wake-ups of pending retry sleeps; lifecycle.stop calls them. */
  const retrySleeps = new Set<() => void>();
  const stopTimer = () => {
    if (timer) clearInterval(timer);
    timer = undefined;
    nextTimerAt = null;
    if (timerOwners.get(wolfDen) === owner) timerOwners.delete(wolfDen);
  };
  /** Pool size at the last successful consolidation: a tick with the same pool has nothing new to save. */
  let lastSavedPool: string | undefined;
  const poolSig = (s: { count: number; tokens: number }) => `${s.count}:${s.tokens}`;
  /**
   * Started once at boot (onEngineReady), with a first-observation fallback for hosts that never call it; idempotent,
   * so there is exactly one per instance. One instance per den is the rule: a process-wide registry (timerOwners) lets
   * only the first live instance on a den run a timer, so duplicate instances built before attach add none. Needs a
   * host (for onEngineClose); without one no timer starts. Cleared when the engine closes or the instance stops.
   */
  function startTimer(host: { hostConsolidationTimer?: boolean; onEngineClose?(fn: () => void): void } | undefined): void {
    if (
      !host ||
      stopped ||
      timer ||
      timerOwners.has(wolfDen) ||
      host.hostConsolidationTimer ||
      (consolidationTrigger !== "timer" && consolidationTrigger !== "hybrid")
    )
      return;
    nextTimerAt = Date.now() + timerMs;
    timer = setInterval(() => {
      nextTimerAt = Date.now() + timerMs;
      void (async () => {
        try {
          if (consolidating || warnedNoKey) return; // no key: a tick would only log its start line and fail again
          const stats = await getPoolStats(wolfDen);
          if (stats.count === 0 || poolSig(stats) === lastSavedPool) return; // empty, or nothing new since the last save
          // Fold the whole pool; runConsolidation then runs the daily promote pass when it is due. A tick never
          // promotes every topic (that is the owner's Promote click).
          console.log("[memory] Timer-triggered consolidation");
          await runConsolidation({ drain: true });
        } catch (err) {
          if (!swallowNoKey(err)) console.error("[memory] timer error:", err instanceof Error ? err.message : err);
        }
      })();
    }, timerMs);
    timer.unref?.();
    timerOwners.set(wolfDen, owner);
    host.onEngineClose?.(stopTimer);
  }

  function maybeConsolidate(ctx: HookContext): Promise<void> {
    if (consolidating) return consolidating;
    return getPoolStats(ctx.wolfDen).then((stats) => {
      if (stats.tokens < consolidationThreshold) return;
      console.log(`[memory] Threshold reached (${stats.tokens} >= ${consolidationThreshold} tokens), consolidating...`);
      return runConsolidation();
    });
  }

  // Consolidation and promote mutate the same session topics, so they run one at a time (pi's orchestrator does the same).
  let opTail: Promise<unknown> = Promise.resolve();
  let inFlight = 0; // consolidations queued or running on the serializer (the plan route's `running`)
  function serialized<T>(op: () => Promise<T>): Promise<T> {
    const run = opTail.then(op, op);
    opTail = run.catch(() => {});
    return run;
  }

  /** Pool → session topics (pi's consolidation), unserialized: callers hold the queue. poolTarget undefined: the whole pool. */
  async function consolidateInner(opts: { poolTarget?: number; minObservations: number; ignoreBackoff?: boolean }): Promise<ConsolidationResult> {
    const before = new Set(await readPoolLines(wolfDen));
    const result = await consolidatePoolRaw(opts);
    if (memoryOff()) {
      lastSavedPool = undefined; // skipped, not saved: the first tick after memory is switched back on must run
      return result;
    }
    // Marker rule: remember the post-run pool (what the run left behind) as "already saved", unless a line appeared
    // that was not in the pre-run pool: an observation arrived mid-run and is unsaved, so clear the marker and let the
    // next tick (the only trigger under `timer`) pick it up. A stats failure must not fail a save that succeeded.
    try {
      const after = await readPoolLines(wolfDen);
      const arrived = after.some((l) => !before.has(l));
      lastSavedPool = arrived ? undefined : poolSig(await getPoolStats(wolfDen));
    } catch {
      lastSavedPool = undefined;
    }
    return result; // a failed run threw above, leaving the old marker
  }
  const wolfHome = resolveWolfHome(context.env ?? process.env);
  /** The named refusal when memory is off for the provider key, else undefined. The sidecar is read per run, so a change applies live. */
  let useOffNoticed = false;
  function memoryOff(): string | undefined {
    const env = context.env ?? process.env;
    const keys = env.WOLFPACK_LOCAL_KEYS_FILE?.trim();
    const file = env.WOLFPACK_KEY_USES_FILE?.trim() || (keys ? keyUsesFileFor(keys) : undefined);
    if (!file) return undefined;
    const uses = readKeyUses(file);
    const off = providersByCapability("memory").filter((p) => !isUseOn(uses, p.id, "memory"));
    if (off.length === 0) {
      useOffNoticed = false;
      return undefined;
    }
    return offMessage(off[0]!.id, "memory");
  }
  async function consolidatePoolRaw(opts: { poolTarget?: number; minObservations: number; ignoreBackoff?: boolean }): Promise<ConsolidationResult> {
    const off = memoryOff();
    if (off) {
      // Skip with a visible notice, once per switch-off; no retry is scheduled.
      if (!useOffNoticed) {
        useOffNoticed = true;
        mem.useOff(off);
      }
      return { observationsProcessed: 0, topicsCreated: 0, topicsMerged: 0, topicsSkipped: 0, claimsSubmitted: 0 };
    }
    return consolidatePool({
      wolfDen,
      wolfName,
      table: getTable(),
      apiKey: apiKeyFor(getTable()),
      kbRoots: kbRoots ?? undefined,
      workStore: recordStore(),
      ...(settings.recordMode.source === "wolf.yaml" ? { workLog: settings.recordMode.value } : {}),
      ...(config.subagentMemory === "on" ? { poolLock: true } : {}),
      ...(config.engine ? { engine: config.engine } : {}),
      defaultDomain,
      domains,
      sessionTopics: durableSessionTopics(wolfDen),
      ...(wolfHome ? { wolfHome } : {}),
      ...(opts.poolTarget !== undefined ? { poolTarget: opts.poolTarget } : {}),
      ...(consolidation?.maxTopics ? { maxTopics: consolidation.maxTopics } : {}),
      minObservations: opts.minObservations,
      ...(opts.ignoreBackoff ? { ignoreBackoff: true } : {}),
      onProgress: (msg) => console.log(`[memory] ${msg}`),
      onTopic: mem.topic,
      onRecord: (r) => mem.recordWritten(r),
      onArchive: mem.topicArchived,
    });
  }
  /** The promote pass over the real KB; the alias resolver is the kb package's, passed in as a function. */
  const runPass = (trigger: PassTrigger) => {
    const off = memoryOff();
    if (off) {
      if (!useOffNoticed) {
        useOffNoticed = true;
        mem.useOff(off);
      }
      throw new Error(off);
    }
    if (!kbRoots) throw new Error("promote needs KB_BASE and KB_OPS (no KB roots configured); nothing was changed");
    const roots = kbRoots;
    return runSessionPromotePass({
      wolfDen,
      wolfName,
      engine: getEngine(),
      kbRoots: roots,
      defaultDomain,
      domains,
      env: context.env ?? process.env,
      trigger,
      resolveEntry: (id) => resolveAliasedEntry(roots, readLedger(roots), id, defaultDomain)?.id ?? null,
      onProgress: (msg) => console.log(`[memory] ${msg}`),
      onEmit: mem.contribution,
      onArchive: mem.topicArchived,
    });
  };
  const consolidateToSessions = (opts: { poolTarget?: number; minObservations: number; ignoreBackoff?: boolean }) => {
    inFlight++;
    return serialized(() => consolidateInner(opts)).finally(() => {
      inFlight--;
    });
  };

  /** Consolidate the pool down to poolTarget (drain: the whole pool, as the timer does). Never overlaps itself. */
  function runConsolidation(opts: { drain?: boolean } = {}): Promise<void> {
    if (consolidating) return consolidating;
    consolidating = (async () => {
      try {
        // minObservations 1: the trigger already decided; the manual-use size floor doesn't apply
        const attempt = () => consolidateToSessions({ ...(opts.drain ? {} : { poolTarget }), minObservations: 1 });
        let consResult: ConsolidationResult;
        try {
          consResult = await attempt();
        } catch (first) {
          // One automatic retry for a timeout or an extraction failure (the model's output was unusable); the manual path never retries.
          const msg = first instanceof Error ? first.message : String(first);
          if (!/timed out|Failed to extract valid output/i.test(msg)) throw first;
          const delay = config.retryDelayMs ?? 30_000;
          console.error(`[memory] Auto-consolidation failed (attempt 1 of 2): ${msg}; retrying in ${Math.round(delay / 1000)}s`);
          // The sleep ends early (and the retry is skipped) when lifecycle.stop runs; the timer never keeps the process alive.
          await new Promise<void>((r) => {
            const t = setTimeout(() => {
              retrySleeps.delete(wake);
              r();
            }, delay);
            t.unref?.();
            const wake = () => {
              clearTimeout(t);
              retrySleeps.delete(wake);
              r();
            };
            retrySleeps.add(wake);
          });
          if (stopped) throw first;
          consResult = await attempt();
        }
        console.log(`[memory] Auto-consolidated into session topics: ${consResult.topicsCreated} created, ${consResult.topicsMerged} updated`);
        // Promotion is its own pass: at most once per active day, topics whose threads were quiet 8 active hours.
        if (kbRoots && dailyPassDue(wolfDen)) {
          markDailyPass(wolfDen);
          const r = await serialized(() => runPass({ kind: "daily" }));
          console.log(`[memory] Daily promote pass: ${r.promoted.length} promoted, ${r.retired.length} retired`);
        }
      } catch (consErr) {
        if (!swallowNoKey(consErr)) console.error("[memory] Auto-consolidation failed:", consErr instanceof Error ? consErr.message : consErr);
      } finally {
        consolidating = null;
      }
    })();
    return consolidating;
  }

  // ─── Actions (consolidate / promote) ──────────────────────────────────────
  let promoting: string | null = null;
  let jobSeq = 0;
  const promotedFeatures = new Map<string, number>();
  if (!kbRoots) console.log("[memory] promote disabled: no KB roots (KB_BASE/KB_OPS); interval ticks only consolidate into session topics");
  const actions: MemoryActions = {
    promoteEnabled: kbRoots !== null,
    isBusy: () => promoting !== null,
    consolidating: () => inFlight > 0,
    nextTimerAt: () => nextTimerAt,
    promotingJob: () => promoting,
    isConsolidating: () => consolidating !== null,
    // A manual Consolidate ignores the retry backoff; the timer/threshold path keeps it.
    consolidate: () => consolidateToSessions({ minObservations: 1, ignoreBackoff: true }),
    // The in-agent confirm (onGraduated) and the hub's approval event (onGraduationApproved) can both name the same feature: promote it once per 10 min.
    promoteForFeature: async (featureId: string) => {
      if (!kbRoots) return;
      const now = Date.now();
      for (const [k, at] of promotedFeatures) if (now - at > 10 * 60_000) promotedFeatures.delete(k);
      if (promotedFeatures.has(featureId)) return;
      promotedFeatures.set(featureId, now);
      await serialized(() => runPass({ kind: "graduation", featureId }));
    },
    onGraduationApproved: async (featureId: string, archivedIds: string[]) => {
      try {
        forgetCompletions(wolfDen, [featureId, ...archivedIds]);
        await actions.promoteForFeature?.(featureId);
      } catch (err) {
        console.log(`[memory] promote after approved graduation of ${featureId} failed: ${err instanceof Error ? err.message : err}`);
      }
    },
    async stampThread(threadId) {
      const ctx = threadCtxs.get(`${wolfDen}\0${threadId}`);
      if (ctx) await stampNewEntries(ctx).catch(() => undefined);
    },
    async holdStamps(threadId, on) {
      const key = `${wolfDen}\0${threadId}`;
      if (on) {
        const ctx = threadCtxs.get(key);
        if (ctx) await stampNewEntries(ctx).catch(() => undefined); // what is written so far belongs to the old focus
        heldStamps.set(key, Date.now());
      } else heldStamps.delete(key);
    },
    async flushThread(threadId) {
      const key = `${wolfDen}\0${threadId}`;
      heldStamps.delete(key);
      const ctx = threadCtxs.get(key);
      threadCtxs.delete(key); // the thread is closing: a later hook sets it again, a replayed close finds nothing
      if (ctx) await queueFlush(ctx, { ignoreHold: true });
    },
    promote(popts) {
      if (promoting) return { status: "already_running", jobId: promoting };
      const jobId = `promote-${Date.now().toString(36)}-${++jobSeq}`;
      promoting = jobId;
      mem.promoteStarted(jobId);
      const done = (async (): Promise<PromoteOutcome> => {
        try {
          const off = memoryOff();
          if (off) {
            // Memory is off for the key: not a failure. Same notice as consolidation (once per switch-off), a plain "skipped" outcome.
            if (!useOffNoticed) {
              useOffNoticed = true;
              mem.useOff(off);
            }
            const skipped: PromoteOutcome = {
              consolidated: 0,
              promoted: {
                sessionId: "durable",
                topicsProcessed: 0,
                topicsMerged: 0,
                topicsCreated: 0,
                topicsSkipped: 0,
                claimsSubmitted: 0,
                topicsHeld: 0,
                trivialSkipped: 0,
                details: [],
              },
              skipped: `skipped: ${off}`,
            };
            mem.promoteFinished(jobId, skipped);
            return skipped;
          }
          if (!kbRoots) throw new Error("promote needs KB_BASE and KB_OPS (no KB roots configured); nothing was changed");
          // One queue slot: nothing interleaves between consolidate and promote. reconcileDen runs at promote start
          // inside promoteSessionTopics, as in pi.
          const { consolidated, promoted } = await serialized(async () => {
            const c = (await consolidateInner({ minObservations: 1 })).observationsProcessed;
            const pass = await runPass({ kind: "owner", ...(popts?.ids?.length ? { ids: popts.ids } : {}) });
            const p = pass.promoteResult ?? {
              sessionId: "durable",
              topicsProcessed: 0,
              topicsMerged: 0,
              topicsCreated: 0,
              topicsSkipped: 0,
              claimsSubmitted: 0,
              topicsHeld: 0,
              trivialSkipped: 0,
              details: [],
            };
            return { consolidated: c, promoted: p };
          });
          const outcome = { consolidated, promoted };
          mem.promoteFinished(jobId, outcome);
          return outcome;
        } catch (err) {
          mem.promoteFailed(jobId, err);
          throw err;
        } finally {
          promoting = null;
        }
      })();
      done.catch(() => {}); // the caller owns the rejection; never an unhandled one
      return { status: "started", jobId, done };
    },
  };
  registerMemoryActions(wolfDen, actions);

  return defineExtension({
    name: "wolfpack-memory",
    runtimes: ["pi-durable"],

    onEngineReady: (info) => startTimer(info),

    lifecycle: {
      stop: () => {
        stopped = true;
        stopTimer();
        for (const wake of [...retrySleeps]) wake();
        unregisterMemoryActions(wolfDen, actions);
        mem.dispose();
      },
    },

    tools: [
      defineTypedTool({
        name: "memory_consolidate",
        description:
          "Consolidate the observation pool into session topics (promote publishes them to the den and KB). Use when you have important context to preserve, or when the pool is getting large.",
        parameters: Type.Object({
          reason: Type.Optional(Type.String({ description: "Why you're consolidating (for logging)" })),
        }),
        async execute(args: { reason?: string }, ctx: ToolContext): Promise<ToolResult> {
          try {
            const stats = await getPoolStats(ctx.wolfDen);
            if (stats.count === 0) {
              return {
                content: [{ type: "text", text: "Nothing to consolidate — pool is empty." }],
              };
            }

            const result = await actions.consolidate();

            return {
              content: [
                {
                  type: "text",
                  text: `Consolidated ${result.observationsProcessed} observations into session topics: ${result.topicsCreated} created, ${result.topicsMerged} updated.`,
                },
              ],
            };
          } catch (err) {
            if (err instanceof V1ClientError && err.code === "unavailable") {
              const owner = (err.details as { owner?: string } | undefined)?.owner ?? "a later feature";
              return { content: [{ type: "text", text: `Consolidation is not available yet (${owner}): ${err.message}` }], isError: true };
            }
            return {
              content: [
                {
                  type: "text",
                  text: `Consolidation failed: ${err instanceof Error ? err.message : String(err)}`,
                },
              ],
              isError: true,
            };
          }
        },
      }),

      // Librarian tools (read-only for now)
      ...(isLibrarian && kbRoots
        ? [
            defineTypedTool({
              name: "kb_inbox",
              description: "List pending contributions in the KB inbox. Shows what wolves have submitted for integration.",
              parameters: Type.Object({
                limit: Type.Optional(Type.Number({ description: "Max items to show (default: 20)" })),
              }),
              async execute(args: { limit?: number }, ctx: ToolContext): Promise<ToolResult> {
                const contributions = drainInbox(kbRoots);
                const limit = args.limit ?? 20;

                if (contributions.length === 0) {
                  return {
                    content: [{ type: "text", text: "KB inbox is empty." }],
                  };
                }

                // Group by wolf
                const byWolf = new Map<string, ParsedContribution[]>();
                for (const c of contributions) {
                  const list = byWolf.get(c.from) ?? [];
                  list.push(c);
                  byWolf.set(c.from, list);
                }

                const lines: string[] = [`## KB Inbox (${contributions.length} pending)`, ""];
                let shown = 0;

                for (const [wolf, items] of byWolf.entries()) {
                  lines.push(`### ${wolf} (${items.length})`);
                  for (const c of items.slice(0, limit - shown)) {
                    const domain = c.domainHint || "?";
                    lines.push(`- ${c.denTopicId} → ${domain}`);
                    shown++;
                    if (shown >= limit) break;
                  }
                  if (shown >= limit && contributions.length > limit) {
                    lines.push(`... +${contributions.length - shown} more`);
                    break;
                  }
                  lines.push("");
                }

                return { content: [{ type: "text", text: lines.join("\n") }] };
              },
            }),

            defineTypedTool({
              name: "kb_contribution",
              description: "View a specific contribution's details by topic ID.",
              parameters: Type.Object({
                topicId: Type.String({ description: "The den_topic_id to look up" }),
              }),
              async execute(args: { topicId: string }, ctx: ToolContext): Promise<ToolResult> {
                const contributions = drainInbox(kbRoots);
                const match = contributions.find((c) => c.denTopicId === args.topicId);

                if (!match) {
                  return {
                    content: [{ type: "text", text: `Not found: ${args.topicId}` }],
                    isError: true,
                  };
                }

                const lines = [
                  `## ${match.denTopicId}`,
                  `From: ${match.from}`,
                  `Domain: ${match.domainHint || "(none)"}`,
                  `Change: ${match.change}`,
                  `Hash: ${match.contentHash.slice(0, 12)}`,
                ];

                if (match.target) lines.push(`Entry: ${match.target}`);
                if (match.group) lines.push(`Part of: ${match.group}`);

                return { content: [{ type: "text", text: lines.join("\n") }] };
              },
            }),

            defineTypedTool({
              name: "kb_parked",
              description: "List parked (stuck) contributions that failed processing. These need manual intervention.",
              parameters: Type.Object({}),
              async execute(_args: unknown, ctx: ToolContext): Promise<ToolResult> {
                const parked = listParked(kbRoots);

                if (parked.length === 0) {
                  return {
                    content: [{ type: "text", text: "No parked items." }],
                  };
                }

                const lines: string[] = [`## Parked Items (${parked.length})`, ""];
                for (const p of parked) {
                  lines.push(`### ${p.wolf}/${p.file}`);
                  lines.push("");
                }

                return { content: [{ type: "text", text: lines.join("\n") }] };
              },
            }),

            defineTypedTool({
              name: "kb_status",
              description: "Get KB status overview: inbox count, parked count, and domain health.",
              parameters: Type.Object({}),
              async execute(_args: unknown, ctx: ToolContext): Promise<ToolResult> {
                const inbox = drainInbox(kbRoots);
                const parked = listParked(kbRoots);

                // Group inbox by domain
                const byDomain = new Map<string, number>();
                for (const c of inbox) {
                  const d = c.domainHint || "unknown";
                  byDomain.set(d, (byDomain.get(d) ?? 0) + 1);
                }

                const lines: string[] = [`## KB Status`, "", `**Inbox:** ${inbox.length} pending`, `**Parked:** ${parked.length} stuck`, ""];

                if (byDomain.size > 0) {
                  lines.push("**By Domain:**");
                  for (const [d, count] of byDomain.entries()) {
                    lines.push(`  - ${d}: ${count}`);
                  }
                }

                return { content: [{ type: "text", text: lines.join("\n") }] };
              },
            }),

            defineTypedTool({
              name: "kb_sweep_status",
              description: "Check the status of the KB sweep. Shows progress if running, or last result if completed.",
              parameters: Type.Object({}),
              async execute(_args: unknown, ctx: ToolContext): Promise<ToolResult> {
                if (!context.sweep) {
                  return {
                    content: [{ type: "text", text: "Sweep manager not initialized." }],
                    isError: true,
                  };
                }

                const status = context.sweep.getStatus();
                const lines: string[] = [`## Sweep Status: ${status.state}`];

                if (status.startedAt) {
                  lines.push(`Started: ${status.startedAt}`);
                }

                if (status.state === "running" && status.progress) {
                  lines.push(`Progress: ${status.progress}`);
                }

                if (status.completedAt) {
                  lines.push(`Completed: ${status.completedAt}`);
                }

                if (status.result) {
                  const r = status.result;
                  lines.push("");
                  lines.push("**Results:**");
                  lines.push(`- Processed: ${r.processed}`);
                  lines.push(`- Created: ${r.created}`);
                  lines.push(`- Merged: ${r.merged}`);
                  lines.push(`- Rejected: ${r.rejected}`);
                  lines.push(`- Parked: ${r.parked}`);
                  lines.push(`- Remaining: ${r.remaining}`);
                  lines.push(`- Duration: ${Math.round(r.duration / 1000)}s`);
                }

                if (status.error) {
                  lines.push(`\n**Error:** ${status.error}`);
                }

                return { content: [{ type: "text", text: lines.join("\n") }] };
              },
            }),
          ]
        : []),
    ],

    sections: [
      section(
        "wolf_memory",
        (ctx) => {
          const content = renderDenContext(ctx.wolfDen, ctx.wolfName, kbRoots ?? undefined);
          return content ?? undefined;
        },
        { frozen: true },
      ),
      section(
        "wolf_memory_retired",
        (ctx) => {
          const roots = kbRoots;
          if (!roots) return undefined;
          const log = readLedger(roots);
          const content = renderRetiredContext(ctx.wolfDen, {
            resolveEntry: (id) => resolveAliasedEntry(roots, log, id, defaultDomain)?.id ?? null,
            readEntry: (id) => {
              const hit = resolveAliasedEntry(roots, log, id, defaultDomain);
              const md = hit ? readEntryMarkdown(roots, hit.domain, hit.id) : null;
              if (!md) return null;
              const field = (k: string) =>
                md
                  .match(new RegExp(`^${k}:\\s*(.+)$`, "m"))?.[1]
                  ?.trim()
                  .replace(/^["']|["']$/g, "") ?? "";
              return { title: field("title") || id, summary: field("summary") };
            },
          });
          return content ?? undefined;
        },
        { frozen: true },
      ),
      section(
        "kb_access",
        (ctx) => {
          const content = renderKbAccess(kbBase, domains);
          return content ?? undefined;
        },
        { frozen: true },
      ),
    ],

    hooks: {
      beforeCompact: (compaction, ctx) => flushBeforeCompact(ctx, compaction.signal),
      afterResponse: (message: AssistantMessage, ctx: HookContext) => {
        // Stamp first, before the observer queue: the observer reads these stamps, never the focus at observe time.
        const stamped = stampNewEntries(ctx).catch((e) => console.error("[memory] focus stamp failed:", e instanceof Error ? e.message : e));
        // Fire-and-forget; one observation at a time per conversation (afterResponse fires per model response, so a
        // tool round fires twice and the second must see the first's watermark).
        // Note the response's crawl tool calls NOW, before they run and before anything can classify this response.
        let planning = false;
        try {
          noteToolCalls(
            ctx.wolfDen,
            ctx.conversationId,
            message.content.flatMap((b) => (b.type === "toolCall" ? [b.name] : [])),
          );
          planning = crawlMode.active(ctx.wolfDen, ctx.conversationId);
        } catch (e) {
          console.error("[memory] crawl planning check failed:", e instanceof Error ? e.message : e);
        }
        // While crawl planning is active or awaiting its re-seed, note the newest committed entry now: the re-seed run
        // (queued, maybe late) looks for this response's own entry after it. If this response already committed, step before it.
        let anchor: Promise<number | undefined> | undefined;
        try {
          if (ctx.conversation && crawlMode.pending(ctx.wolfDen, ctx.conversationId)) {
            const fp = fingerprint(message.content);
            anchor = ctx.conversation
              .messagesSince(0)
              .then((cs) => {
                const max = cs.reduce((m, c) => Math.max(m, c.entryId), 0);
                const last = [...cs].reverse().find((c) => c.message.role === "assistant");
                return fp && last && fingerprint(last.message.content) === fp ? last.entryId - 1 : max;
              })
              .catch(() => undefined);
          }
        } catch {
          /* no anchor: the re-seed falls back to the newest entry */
        }
        const prev = observing.get(ctx.conversationId) ?? Promise.resolve();
        const run = Promise.all([prev, stamped])
          .then(() => observeConversation(message, ctx, { planning, anchor, final: !message.content.some((b) => b.type === "toolCall") }))
          .catch((err) => {
            if (swallowNoKey(err)) return;
            console.error("[memory] observation error:", err instanceof Error ? err.message : err);
          });
        observing.set(ctx.conversationId, run);
        void run.finally(() => {
          if (observing.get(ctx.conversationId) === run) observing.delete(ctx.conversationId);
        });
      },
    },
  });
}

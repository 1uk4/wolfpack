/**
 * Wolfpack Tasks Extension — Unified Implementation (Pi-Durable)
 *
 * Work system tools for agent-managed task workflows.
 * Uses @wolfpack/kb-core and kb-store/client for work operations.
 */
import { defineTypedTool } from "./typed-tool.js";
import { readFile, writeFile, mkdir, unlink } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { createEngine, engineSteps, loadModelTable, type Engine } from "@wolfpack/engine";
import type { KbRoots } from "@wolfpack/kb-core";
import { join, dirname } from "node:path";
import {
  defineExtension,
  section,
  Type,
  type ExtensionContext,
  type Section,
  type SectionContext,
  type ToolContext,
  type ToolResult,
} from "@wolfpack/engine/extension";
import { confirmCard, pagedCard } from "@wolfpack/engine/turn";
import { scheduledForToAt } from "./schedule-at.js";
import { SHIP_UI_CHECKLIST, touchesConsole } from "./ship-checklist.js";
import type { Card } from "@wolfpack/protocol";
import { drainWorkObservations, memoryActionsFor, wolfWorkIdentity } from "@wolfpack/wolfd/memory";
import { type WorkItem, STAGE_ORDER, isComplete, roleOfWorkKind, doneStageName, isDoneStage, STAGE_PHASES } from "@wolfpack/kb-core";
import type { CreateWorkInput } from "@wolfpack/kb-store/client";
import { listSubscribedDomains, formatDomainChoices } from "@wolfpack/kb-core";
import {
  renderWorkingDocument,
  extractRecord,
  replaceRecordSection,
  syncFeatureStage,
  readyToGraduate,
  readinessOf,
  readyBoundContext,
  readyBoundReply,
  renderGraduationPreview,
  initiativeOf,
  type GraduationPreview,
  resolveShipPolicy,
  rollupToParent,
  recordFeatureId,
  renderFeatureView,
  renderFeatureRecord,
  shouldBindOnCreate,
  createSerial,
  notBoundReason,
  withHeadsUp,
  UNBOUND_CONTEXT,
  BINDING_RULES,
  GRADUATION_RULES,
  completeLine,
  unboundCompleteNotice,
  peekEndedNotice,
  clearEndedNotice,
  writeEndedNotice,
  threadOfConversation,
  HttpWorkRecordStore,
  distillTaskToFeature,
  sweepPendingDistills,
  runFinalPass,
  type WorkRecordStore,
  readThreadAutoShipSetting,
  createFocusStore,
} from "@wolfpack/memory";
import { type BindingScope, readFocusOfConversation, readConversationBinding, resolveBindingRoot } from "./conversation-binding.js";
import { WolfId as WolfIdSchema } from "@wolfpack/kb-core";
import { redactUrl } from "@wolfpack/kb-core/redact";
import { hubTargetFromEnv } from "@wolfpack/memory";
import { V1ClientError } from "@wolfpack/client";
import { routeField } from "./tool-schema.js";
import {
  WorkClient,
  WorkQueuedError,
  WorkRefusedError,
  handoffText,
  overrideNote,
  GRADUATION_TIMEOUT_MS,
  WORK_TIMEOUT_MS,
  shipAndRollup,
} from "./work-client.js";
import { createGraduation } from "./graduation.js";
import { registerGraduationActions, unregisterGraduationActions, threadRunningCheckFor, THREAD_RUNNING_MESSAGE } from "./memory-actions.js";

type WorkItemKind = CreateWorkInput["kind"];

// Roles and phases, never kind or stage names: the workspace shape decides which kind is a deliverable, a container or a unit.
const isDeliverable = (kind: unknown): boolean => roleOfWorkKind(String(kind)) === "deliverable";
const isContainer = (kind: unknown): boolean => roleOfWorkKind(String(kind)) === "container";
const isUnit = (kind: unknown): boolean => roleOfWorkKind(String(kind)) === "unit";
const isActive = (stage: unknown): boolean => STAGE_PHASES[String(stage)] === "active";
type WorkItemStage = (typeof STAGE_ORDER)[number];

// ─── Types ─────────────────────────────────────────────────────────────────

export interface TasksConfig {
  /**
   * Ship policy. `true`: task_done ships without asking. `false`: it always asks (when someone can answer).
   * Unset: WOLFPACK_TASK_SHIP=auto ships everywhere, else the thread's auto-ship toggle (composer; default off = confirm). A confirm policy raises a confirm card in an interactive
   * thread and ships on the user's yes; it ships at once when headless (see `canAsk`).
   */
  autoShip?: boolean;
  /** Engine for graduation's distill (default: the wolf's model table). Test seam. */
  engine?: () => Engine;
  /** KB roots for graduation (default: KB_BASE / KB_OPS, den-local state under <den>/kb). Test seam. */
  kbRoots?: KbRoots;
  /** Work API store for graduation's pool drain (default: from context.env, else the process env). Test seam. */
  workStore?: WorkRecordStore;
  /** `memory.workLog` (durable.ts copies it from the memory block): `append` flushes a task's log before ship/unbind and distills it into its feature on ship/archive. Default (absent) is append; `fold` leaves all of this off. */
  workLog?: "fold" | "append";
  /** `memory.subagentMemory` (durable.ts copies it): `on` takes the pool lock for the graduation drain. Default off: no lock. */
  subagentMemory?: "on" | "off";
  /** `memory.consolidation.timeoutMs` (durable.ts copies it): longest a graduation drain may run. Default DEFAULT_CONSOLIDATION.timeoutMs. */
  drainTimeoutMs?: number;
  /** Base delay between preview retries of a batch graduation (default 3000 ms; attempt n waits n+1 times this). Test seam. */
  graduationRetryMs?: number;
}

interface ActiveBinding {
  taskId: string;
  domain: string;
  boundAt: string;
  /** The task's parent feature at bind time. */
  featureId?: string;
}

// ─── Binding State ─────────────────────────────────────────────────────────

/**
 * A subagent child (PI_SUBAGENT_AGENT) never binds: the binding file lives in
 * the orchestrator's den and is theirs. No binding context or rules, no
 * auto-bind, no heads-up; task_bind / task_unbind refuse. Other tools keep working.
 */
const isSubagent = () => !!process.env.PI_SUBAGENT_AGENT;
const bindSerial = createSerial();
const SUBAGENT_NO_BIND = "Subagents don't bind: the orchestrator owns the binding.";
const heads = (reply: string, working: { id: string; title?: string }, bound: { id: string; title?: string } | null) =>
  isSubagent() ? reply : withHeadsUp(reply, working, bound);

/** Why a task conversation can't bind. */
const TASK_CONV_NO_BIND = "Task conversations don't bind: the owning conversation holds the binding (you see it read-only).";

/** This conversation's binding (through its lineage), read fresh every call. */
async function readBinding(scope: BindingScope): Promise<ActiveBinding | null> {
  if (isSubagent()) return null;
  return readStored(scope);
}

/**
 * Per den: how to tell a bound item has completed (graduated/archived, or a task shipped inside a feature). Set by the
 * tasks extension that owns the den's Work client; a completion that happened elsewhere (the console, the Work API)
 * is only visible by asking.
 */
const completionChecks = new Map<string, { check: (id: string) => Promise<string | null>; forget: (id: string) => void }>();

/** Drop the cached completion lookup of these items on this den (a graduation happened outside the wolf). */
export function forgetCompletions(wolfDen: string, ids: string[]): void {
  for (const id of ids) completionChecks.get(wolfDen)?.forget(id);
}

/**
 * The stored binding for this conversation, with self-detection: when the bound item has completed (someone else
 * shipped or graduated it) this conversation unbinds itself, leaves the once-only notice, and reads as unbound.
 */
async function readStoredFull(scope: BindingScope): Promise<{ binding: ActiveBinding | null; root: number; readOnly: boolean }> {
  const { binding, root, readOnly } = await readConversationBinding(scope);
  if (!binding) return { binding: null, root, readOnly };
  const title = await completionChecks.get(scope.wolfDen)?.check(binding.itemId);
  if (title !== null && title !== undefined) {
    // A task conversation only sees its owner's binding: it can't clear it, but it must not act on a completed item.
    if (!readOnly && readFocusOfConversation(scope.wolfDen, root)?.itemId === binding.itemId) {
      createFocusStore(scope.wolfDen).setForConversation(root, null);
      writeEndedNotice(scope.wolfDen, threadOfConversation(scope.wolfDen, root), { workId: binding.itemId, title, at: new Date().toISOString() });
    }
    return { binding: null, root, readOnly };
  }
  return {
    binding: { taskId: binding.itemId, domain: binding.workspace, boundAt: binding.since, ...(binding.featureId ? { featureId: binding.featureId } : {}) },
    root,
    readOnly,
  };
}

async function readStored(scope: BindingScope): Promise<ActiveBinding | null> {
  return (await readStoredFull(scope)).binding;
}

/** The work item this conversation is bound to (memory tags observations with it). Null when unbound. */
export async function readBoundTask(scope: BindingScope): Promise<{ taskId: string; featureId?: string } | null> {
  const b = await readStored(scope); // unlike the tools, memory tagging ignores the pi-subagent env flag
  return b ? { taskId: b.taskId, ...(b.featureId ? { featureId: b.featureId } : {}) } : null;
}

/**
 * Focus this conversation's thread on an item. Returns an error text (read-only conversation), or null when written.
 * Focus excludes nobody: another thread may focus the same item (the hold, taken by task_claim, is the only exclusivity).
 */
async function writeBinding(scope: BindingScope, taskId: string, domain: string, featureId?: string): Promise<string | null> {
  if (isSubagent()) return SUBAGENT_NO_BIND;
  const { root, readOnly } = await resolveBindingRoot(scope);
  if (readOnly) return TASK_CONV_NO_BIND;
  createFocusStore(scope.wolfDen).setForConversation(root, {
    itemId: taskId,
    workspace: domain,
    since: new Date().toISOString(),
    ...(featureId ? { featureId } : {}),
  });
  return null;
}

/** Clears the lineage binding. Returns false when it could not (task conversation or subagent: read-only). */
async function clearBinding(scope: BindingScope): Promise<boolean> {
  if (isSubagent()) return false;
  const { root, readOnly } = await resolveBindingRoot(scope);
  if (readOnly) return false;
  createFocusStore(scope.wolfDen).setForConversation(root, null);
  clearEndedNotice(scope.wolfDen, threadOfConversation(scope.wolfDen, root)); // a deliberate unbind supersedes a pending "your item is complete"
  return true;
}

const STAYS_BOUND = "It stays bound in the owner thread: task conversations don't unbind.";

// ─── Helpers ───────────────────────────────────────────────────────────────

function stageIcon(item: WorkItem): string {
  if (isComplete(item)) return "☑️";
  if (isActive(item.stage)) return "→";
  return "○";
}

function formatWorkItem(item: WorkItem, isActive: boolean = false): string {
  const icon = stageIcon(item);
  const active = isActive ? " ← active" : "";
  return `${icon} [${item.id}] ${item.title} (${item.stage})${active}`;
}

function formatHierarchy(feature: WorkItem, children: WorkItem[], activeId: string | null): string {
  const lines: string[] = [];
  const completed = children.filter((c) => isComplete(c)).length;
  lines.push(`**Feature:** [${feature.id}] ${feature.title}`);
  lines.push(`  Stage: ${feature.stage} | ${completed}/${children.length} tasks shipped`);
  lines.push("");

  if (children.length > 0) {
    lines.push("**Tasks:**");
    for (const child of children) {
      const isActiveTask = child.id === activeId;
      lines.push(`  ${formatWorkItem(child, isActiveTask)}`);
    }
  }

  return lines.join("\n");
}

/**
 * With an explicit context.env (sandbox) the client never falls back to process.env. Writes that cannot reach the hub wait in
 * <den>/factory/work-outbox and are sent in order once it is back (see WorkClient.flush).
 */
function makeClient(wolfDen: string, wolfName: string, env?: NodeJS.ProcessEnv): WorkClient {
  const outbox = join(wolfDen, "factory", "work-outbox");
  const w = wolfWorkIdentity(env ?? process.env, wolfName);
  return new WorkClient(w.endpoint, w.token, WORK_TIMEOUT_MS, outbox, w.wolf);
}

/** How often saved writes are retried when no new write comes along to push them. */
const OUTBOX_FLUSH_MS = 30_000;

/** A tool's error reply; a write saved in the outbox is not an error: the model is told it is queued and must not retry. */
function failed(err: unknown, prefix = "Failed"): ToolResult {
  if (err instanceof WorkQueuedError) return { content: [{ type: "text", text: err.message }] };
  return { content: [{ type: "text", text: `${prefix}: ${err instanceof Error ? err.message : err}` }], isError: true };
}

/** The hub (WOLFPACK_HUB_URL / WOLFPACK_HUB_TOKEN, as the console and crawl release read them), or null when none is configured. */
const NO_HUB = "No hub configured (set WOLFPACK_HUB_URL and WOLFPACK_HUB_TOKEN, or WORK_ENDPOINT (the hub base URL) with WORK_TOKEN): this needs a hub.";

/** A hub claim/release failure as the wolf sees it: 409 names the holder, others pass the hub's message; credentials never shown. */
export function hubErrorText(err: unknown, id: string, hubUrl: string, apiKey?: string): string {
  const e = err as { code?: string; message?: string; details?: { holder?: unknown } };
  const scrub = (t: string) => {
    let out = t.replace(/(\/\/)[^/@\s]*@/g, "$1").replace(/(https?:\/\/[^\s?#]*)[?#][^\s]*/g, "$1");
    if (apiKey) out = out.split(apiKey).join("[redacted]");
    return out;
  };
  if (e?.code === "conflict" && typeof e.details?.holder === "string") return `${id} is held by ${scrub(e.details.holder)}`;
  if (e?.code === "conflict") return scrub(e.message ?? `${id} is held by another wolf`);
  const msg = scrub(e?.message ?? String(err));
  if (!e?.code) return `could not reach the hub at ${redactUrl(hubUrl)}: ${msg}`;
  return msg;
}

// ─── Extension Factory ─────────────────────────────────────────────────────

export default function createTasksExtension(config: TasksConfig, context: ExtensionContext): ReturnType<typeof defineExtension> {
  const { wolfDen, wolfName, domains } = context;

  const env = context.env ?? process.env;
  // Ship policy: `config.autoShip` wins when set (tests). Else the thread's own stored toggle decides (off = card, even under WOLFPACK_TASK_SHIP=auto); with none stored,
  // WOLFPACK_TASK_SHIP=auto ships everywhere, else the card. Unknown = ask, read per call (wolfd keeps it in
  // <den>/factory/conversations/<cid>/thread-settings.json, so a flip applies to the very next task_done).
  const envAuto = resolveShipPolicy(env) === "auto";
  const autoShipFor = (ctx: ToolContext): boolean => config.autoShip ?? readThreadAutoShipSetting(wolfDen, ctx.conversationId) ?? envAuto;
  const client = makeClient(wolfDen, wolfName, context.env);
  /** The bound item for the tools: this conversation's thread focus (packages/memory focus-file, ADR 0036), read fresh each call. */
  const readBound = (ctx: ToolContext): Promise<ActiveBinding | null> => readBinding(ctx);
  // Drain the outbox while the wolf is idle too; unref'd so it never keeps a process alive.
  setInterval(() => {
    if (client.queued) client.flush().catch(() => {});
  }, OUTBOX_FLUSH_MS).unref();

  /**
   * The hub as its own SDK client (WOLFPACK_HUB_URL / WOLFPACK_HUB_TOKEN; the Work endpoint and token only when those are unset), never
   * queued in the outbox. A start, release or request must reach the hub, which may not be the Work client's endpoint. Read per call.
   */
  function hubClient(): { url: string; key: string; client: WorkClient } | undefined {
    // The Work endpoint's token comes from the wolf token helper (explicit pair, else the per-wolf credential); WOLFPACK_HUB_URL/TOKEN is
    // an explicit hub target and stays a shared token. A per-wolf token names the actor, so X-Wolf is sent only otherwise (decision 0043).
    const id = wolfWorkIdentity(env as Record<string, string | undefined>, wolfName);
    const t = hubTargetFromEnv(env as Record<string, string | undefined>, { endpoint: id.endpoint, token: id.token });
    const explicit = !!env.WOLFPACK_HUB_URL?.trim();
    return t?.token
      ? { url: t.baseUrl, key: t.token, client: new WorkClient(t.baseUrl, t.token, WORK_TIMEOUT_MS * 5, undefined, explicit ? wolfName : id.wolf) }
      : undefined;
  }
  /** The hub client acting as this wolf for claim and release, or an error text. */
  function hubFor(): { url: string; key: string; client: WorkClient } | { error: string } {
    const hub = hubClient();
    if (!hub) return { error: NO_HUB };
    if (!WolfIdSchema.safeParse(wolfName).success)
      return { error: `Cannot claim: "${wolfName}" is not a valid wolf id (lower-case letters, digits, hyphens).` };
    return hub;
  }
  /**
   * The graduate request this wolf last had the hub accept for an item, kept beside the previews (a worker token cannot list the hub's
   * requests). Lets the reconcile say "approval pending" once the preview token is spent, instead of "preview expired".
   */
  const filedMarker = (id: string) => join(wolfDen, "tasks", "graduation", `filed-${id}.json`);
  async function rememberGraduateRequest(id: string, requestId: string): Promise<void> {
    try {
      await mkdir(dirname(filedMarker(id)), { recursive: true });
      await writeFile(filedMarker(id), JSON.stringify({ requestId, at: new Date().toISOString() }));
    } catch {
      /* the request is on the hub; only the reminder failed */
    }
  }
  const FILED_MARKER_MAX_AGE_MS = 7 * 24 * 3_600_000;
  async function filedGraduateRequest(id: string): Promise<string | undefined> {
    try {
      const r = JSON.parse(await readFile(filedMarker(id), "utf-8")) as { requestId?: unknown; at?: unknown };
      const age = Date.now() - Date.parse(String(r.at));
      if (!(age >= 0 && age <= FILED_MARKER_MAX_AGE_MS)) return undefined; // too old (or unreadable date): the request may long be decided
      return typeof r.requestId === "string" ? r.requestId : undefined;
    } catch {
      return undefined;
    }
  }
  /** A new preview starts a new offer: the earlier filed-request reminder no longer describes it. */
  async function offerPreview(id: string, conv: number | undefined): Promise<GraduationPreview> {
    await unlink(filedMarker(id)).catch(() => {
      /* none */
    });
    return graduation.preview(id, conv);
  }
  /**
   * File an owner-approval request on the hub (POST <hub>/v1/work/:id/requests). Never acts on the item. Returns the request id and
   * whether it was already pending; throws on anything else, so a tool can only say "queued" when the hub holds the request.
   * Plain fetch, not WorkClient: the outbox would turn a hub outage into a "queued" success that persists nothing on the hub.
   */
  async function fileRequest(
    id: string,
    body: { kind: "graduate" | "archive" | "reassign"; preview?: unknown; target?: string },
  ): Promise<{ requestId: string; existing: boolean }> {
    const hub = hubClient();
    if (!hub) throw new Error(`${NO_HUB} The owner cannot be asked.`);
    try {
      const filed = await hub.client.fileRequest(id, body); // the SDK's work.fileRequest against the hub, never queued in the outbox
      if (body.kind === "graduate") await rememberGraduateRequest(id, filed.requestId);
      return filed;
    } catch (err) {
      if (err instanceof WorkQueuedError || err instanceof WorkRefusedError) throw err;
      // A typed SDK failure keeps its code (a transport or hub 5xx), so the wolf can tell a hub fault from a refusal.
      const code = err instanceof V1ClientError ? ` (${typeof err.details?.code === "string" ? err.details.code : err.code})` : "";
      throw new Error(`the hub did not take the request${code}: ${err instanceof Error ? err.message : err}`);
    }
  }
  const QUEUE_TAIL = "Nothing is sent until the owner approves it from the thread card, the Work page or Needs-you.";
  const queuedText = (rid: string, existing: boolean, id: string, what: string): string =>
    existing
      ? `Already queued for the owner's approval: request ${rid} for ${id} is pending (${what}). ${QUEUE_TAIL} Do not file it again.`
      : `Queued for the owner's approval: request ${rid} for ${id}, ${what}. ${QUEUE_TAIL}`;
  const text = (t: string, isError = false): ToolResult => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) });

  // ── Ship confirmation ───────────────────────────────────────────────────
  // task_done in a confirm policy raises a one-field confirm card (see engine/cards.ts) instead of shipping. The
  // user's answer starts the next turn; the model then calls task_done again with confirm: false, which ships only if
  // the structured card-answer for THAT card says yes (never the model's say-so, never parsed text).

  /**
   * Confirm only when someone can answer: the host serves the card protocol (capabilities.askCards: wolfd, not a pi or
   * Telegram-only host), the tool runs inside a durable conversation, and that is not a task-owned one (a subagent:
   * nobody reads its cards). Otherwise task_done ships at once.
   */
  const cardCapable = context.capabilities?.askCards === true;
  async function canAsk(ctx: ToolContext): Promise<boolean> {
    if (!cardCapable || !ctx.conversation?.latestCard) return false;
    // Only a conversation positively known to be task-owned ships unasked; a failed or empty lookup asks (fail closed).
    try {
      return (await ctx.conversation.classify())?.kind !== "task";
    } catch {
      return true;
    }
  }

  /** First line of a successful ship result; the spent-yes check reads it back. */
  const shippedLine = (id: string) => `Shipped: ${id}`;
  /**
   * wolfd's end-of-feature flow (wolfd/threads/end-of-feature.ts, parsed in subagent-merge.ts ShipEvents) keys on this exact line, directly
   * after `Shipped: <id>`: `Feature-complete: <featureId>`. It is written when every other child of the real feature is done
   * (shipped, live or archived; a feature with no other child counts). Keep the format in step with FEATURE_COMPLETE_LINE.
   */
  const featureCompleteLine = (featureId: string) => `Feature-complete: ${featureId}`;
  const othersDone = (all: WorkItem[], featureId: string, id: string) =>
    all.filter((i) => i.partOf === featureId && i.id !== id).every((i) => i.archived === true || isComplete(i));

  /** Single-id card: its one field label is the exact key; it carries the id and the title at ask time. */
  const shipLabel = (title: string, id: string) => `Ship "${title}" (${id})?`;
  const shipCard = (title: string, id: string) =>
    pagedCard(
      confirmCard({
        tool: "task_done",
        question: shipLabel(title, id),
        description: `Work item ${id}: ${title}. Marks it done; this can't be undone from the card.`,
        confirmLabel: "Ship",
        rejectLabel: "Not yet",
      }),
    );
  /** Several ids: ONE card with a multi field, one option per task (value = id), all ticked, at least one. */
  const SHIPS_FIELD = "ships";
  const optionLabel = (title: string, id: string) => `${title} (${id})`;
  const shipsCard = (entries: { id: string; title: string }[]): Card =>
    pagedCard({
      tool: "task_done",
      title: `Ship ${entries.length} tasks?`,
      fields: [
        {
          id: SHIPS_FIELD,
          kind: "multi",
          label: `Ship these ${entries.length} tasks?`,
          options: entries.map((e) => ({ value: e.id, label: optionLabel(e.title, e.id) })),
          default: entries.map((e) => e.id),
          min: 1,
        },
      ],
    });
  const textLines = (m: { message: { content?: unknown } }): string[] => {
    const c = m.message.content;
    const blocks = Array.isArray(c)
      ? (c as { type?: string; text?: string }[]).filter((x) => x?.type === "text" && typeof x.text === "string").map((x) => x.text as string)
      : [typeof c === "string" ? c : ""];
    return blocks.flatMap((x) => x.split("\n"));
  };

  /** Raised in this round, before the card reaches the transcript (late parallel calls): conversation:item -> time. */
  const raisedThisRound = new Map<string, { title: string; at: number }>();
  /** Parallel calls of one round land within milliseconds; an older entry whose card never reached the transcript is stale. */
  const ROUND_MS = 30_000;
  /** Calls of one round start together: the first waits this long for its siblings, then raises ONE card for all of them. */
  const FOLD_MS = 100;
  /** Open fold window per conversation: the ids (-> title) the leader call will put on its card. */
  const folding = new Map<string, Map<string, string>>();

  type ShipState = "approved" | "declined" | "pending" | "none";

  /**
   * Where `id` stands in the newest card that asks about it at this title: a single confirm card, or an option of a
   * multi ships card. "approved" needs an answered yes/pick that no ship has used yet (a yes is spent once a ship of
   * this id followed it); "declined" is an answered card that left it out (or said no).
   */
  async function shipState(ctx: ToolContext, id: string, title: string, confirmFalse: boolean): Promise<ShipState> {
    const single = shipLabel(title, id);
    const multi = optionLabel(title, id);
    const found = await ctx.conversation!.latestCard!("task_done", (c) => {
      if (c.fields.length !== 1) return false;
      const f = c.fields[0];
      if (f.kind === "multi") return f.id === SHIPS_FIELD && f.options.some((o) => o.value === id && o.label === multi);
      return f.label === single;
    });
    const round = `${ctx.conversationId}:${id}`;
    const marker = raisedThisRound.get(round);
    // The transcript has the card now (any status), or the marker aged out without one: drop it.
    if (found || (marker && Date.now() - marker.at > ROUND_MS)) raisedThisRound.delete(round);
    if (!found) return raisedThisRound.get(round)?.title === title ? "pending" : "none";
    if (found.status === "pending") return "pending";
    if (found.status !== "answered") return "none";
    const ans = found.answers?.[found.card.fields[0].id] as { value?: unknown } | undefined;
    const yes = found.card.fields[0].kind === "multi" ? Array.isArray(ans?.value) && (ans!.value as unknown[]).includes(id) : ans?.value === true;
    if (!yes) return "declined";
    if (!confirmFalse) return "none";
    return found.laterResults.some((m) => textLines(m).includes(shippedLine(id))) ? "none" : "approved";
  }

  interface GateVerdict {
    /** Return this instead of shipping. */
    hold?: ToolResult;
    /** Ids cleared to ship now. */
    ship: string[];
    /** Ids the user left out of their answer. */
    notShipped: string[];
  }

  /**
   * Decide a task_done on `ids`. Ship all when the policy is auto or nobody can answer (an explicit confirm: true keeps
   * the legacy "call again" text). Otherwise ship only on confirm: false, and only ids with a yes on their newest card
   * that no ship has used yet; ids with no card are asked about in ONE card (one confirm for a single id, one
   * multi-select for several), and parallel calls of the same round fold into that card.
   */
  async function shipGate(ctx: ToolContext, args: { confirm?: boolean }, ids: string[], titleOf: (id: string) => Promise<string>): Promise<GateVerdict> {
    const listed = ids.join(", ");
    if (autoShipFor(ctx) || !(await canAsk(ctx))) {
      return args.confirm === true
        ? {
            hold: { content: [{ type: "text", text: `Confirmation required to ship ${listed}. Call task_done again with confirm: false to ship.` }] },
            ship: [],
            notShipped: [],
          }
        : { ship: ids, notShipped: [] };
    }
    const conv = String(ctx.conversationId);
    const titles = new Map<string, string>();
    for (const id of ids) titles.set(id, await titleOf(id));
    const states = new Map<string, ShipState>();
    for (const id of ids) states.set(id, await shipState(ctx, id, titles.get(id)!, args.confirm === false));
    const of = (s: ShipState) => ids.filter((id) => states.get(id) === s);
    if (of("pending").length) {
      return {
        hold: {
          content: [
            {
              type: "text",
              text: `The user was already asked whether to ship ${of("pending").join(", ")}; their answer is pending. Do not ask again: your turn ends here.`,
            },
          ],
          endTurn: true,
        },
        ship: [],
        notShipped: [],
      };
    }
    const ask = of("none").concat(of("approved").length ? [] : of("declined"));
    if (!ask.length) return { ship: of("approved"), notShipped: of("declined") };
    // Parallel calls of one round fold into one card: the first call that needs to ask opens a window (checked and
    // set without an await in between), later ones add their ids and end; the first raises the card for them all.
    const open = folding.get(conv);
    if (open) {
      for (const id of ask) open.set(id, titles.get(id)!);
      return {
        hold: {
          content: [
            {
              type: "text",
              text: `Folded into the ship question raised by another task_done call of this round (${ask.join(", ")}). Do not ask again: your turn ends here.`,
            },
          ],
          endTurn: true,
        },
        ship: [],
        notShipped: [],
      };
    }
    const batch = new Map<string, string>(ask.map((id) => [id, titles.get(id)!]));
    folding.set(conv, batch);
    await new Promise((r) => setTimeout(r, FOLD_MS));
    folding.delete(conv);
    const entries = [...batch].map(([id, title]) => ({ id, title }));
    const many = entries.length > 1;
    const idList = entries.map((e) => e.id).join(", ");
    const checklist = (await touchesConsole(
      ctx.cwd,
      ctx.wolfName,
      entries.map((e) => e.title),
    ))
      ? `\n${SHIP_UI_CHECKLIST}`
      : "";
    // Marked only now: a throw above must not leave a "pending, don't ask" window with no card behind it.
    const now = Date.now();
    for (const e of entries) raisedThisRound.set(`${ctx.conversationId}:${e.id}`, { title: e.title, at: now });
    return {
      hold: {
        content: [
          {
            type: "text",
            text: many
              ? `Asked the user which of ${idList} to ship (one card). Your turn ends here. When they answer, call task_done once more with ids [${idList}] and confirm: false: only the ones they picked ship.${checklist}`
              : `Asked the user to confirm shipping ${idList}. Your turn ends here. If they answer yes, call task_done again with confirm: false to ship it; if no, do not ship.${checklist}`,
          },
        ],
        card: many ? shipsCard(entries) : shipCard(entries[0].title, entries[0].id),
      },
      ship: [],
      notShipped: [],
    };
  }

  // ── Batch graduation ────────────────────────────────────────────────────
  // task_graduate(ids) distills the eligible items in parallel (previews land in the same per-wolf store wolfd's
  // pendingPreview reads), then raises ONE multi-select card. The owner's console graduates the picked ones; this wolf
  // never graduates anything. Without a card surface it files one approval request per eligible item.
  const GRAD_PREVIEW_PARALLEL = 3;
  const GRAD_PREVIEW_RETRIES = 4;
  const GRAD_RETRY_MS = config.graduationRetryMs ?? 3000;
  /** A refusal that passes by itself: the hub queue or a busy curator or a dropped connection. */
  const transientPreview = (e: unknown): boolean => {
    const code = (e as { code?: unknown } | null)?.code;
    if (typeof code === "string" && /^(rate_limited|busy|timeout|ECONNRESET|ECONNREFUSED)$/.test(code)) return true;
    return /\b(rate_limited|ECONNRESET|ECONNREFUSED)\b|fetch failed/.test(e instanceof Error ? e.message : String(e));
  };
  async function previewWithRetry(id: string, conv: number | undefined): Promise<GraduationPreview> {
    for (let n = 0; ; n++) {
      try {
        return await offerPreview(id, conv);
      } catch (e) {
        if (n >= GRAD_PREVIEW_RETRIES || !transientPreview(e)) throw e;
        await new Promise((r) => setTimeout(r, GRAD_RETRY_MS * (n + 1)));
      }
    }
  }
  const kindRank = (k: string): number => (isDeliverable(k) ? 0 : isContainer(k) ? 1 : 2);
  /** When the item finished, as a timestamp (shipped date, else last update); the dates are compared as instants, not as text. Unparseable = oldest. */
  const finishedAt = (i: WorkItem): number => {
    const t = Date.parse(String((i as { shipped?: string }).shipped ?? i.updated ?? ""));
    return Number.isNaN(t) ? 0 : t;
  };
  const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();

  /** After the owner answered: per id, graduated / picked but not graduated / not picked / could not be checked. Reads the hub and the card answer; claims nothing it cannot see. */
  async function reconcileGraduation(ctx: ToolContext, ids: string[]): Promise<ToolResult> {
    const lines: string[] = [];
    for (const id of ids) {
      let item: WorkItem;
      try {
        item = await client.get(id);
      } catch (err) {
        lines.push(`${id}: could not be checked (${err instanceof Error ? err.message : err})`);
        continue;
      }
      if (item.graduated) {
        lines.push(`${id}: graduated`);
        continue;
      }
      if (item.archived === true) {
        lines.push(`${id}: archived, not graduated`);
        continue;
      }
      // The newest task_graduate card that offered this id, when the conversation can show it: tells "not picked" from "picked but not done".
      let picked: boolean | undefined;
      try {
        const found = await ctx.conversation?.latestCard?.("task_graduate", (c) =>
          c.fields.some((f) => f.id === "picked" && f.kind === "multi" && f.options.some((o) => o.value === id)),
        );
        if (found?.status === "answered") {
          const v = (found.answers?.picked as { value?: unknown } | undefined)?.value;
          picked = Array.isArray(v) && v.includes(id);
        }
      } catch {
        /* the card is not readable: say so below */
      }
      if (picked === true) {
        // The owner picked it, but nothing graduates until a request is filed and approved: file it now from the stored preview and say what happened.
        try {
          const pending = await graduation.actions.pendingPreview(id);
          if (!pending) {
            // No preview left: either it expired, or this wolf already filed the request (confirm spends the preview).
            const rid = await filedGraduateRequest(id);
            if (rid) {
              lines.push(
                `${id}: picked; an approval request (${rid}) was filed and may still be pending on the hub (it graduates when the owner approves it, in Needs you)`,
              );
              continue;
            }
            throw new Error("its stored preview expired; offer it again to get a fresh one");
          }
          const done = await graduation.actions.confirm(id, pending.token, ctx.conversationId);
          lines.push(
            `${id}: picked, approval request ${done.requestId} ${done.status === "pending" ? "already pending" : "filed"}; it graduates when the owner approves it (Needs you)`,
          );
        } catch (err) {
          lines.push(`${id}: picked but NOT graduated: ${err instanceof Error ? err.message : err}; still eligible, offer it again later`);
        }
        continue;
      }
      lines.push(
        picked === false
          ? `${id}: not picked: still eligible, offer it again later`
          : `${id}: NOT graduated (the card answer could not be read, so picked or not is unknown): still eligible`,
      );
    }
    return text(`Graduation check:\n${lines.join("\n")}\nReport only what is listed as graduated as done.`);
  }

  async function graduateMany(ctx: ToolContext, ids: string[], named: ReadonlySet<string>, reconcile: boolean): Promise<ToolResult> {
    if (reconcile) return reconcileGraduation(ctx, ids);
    const byId = new Map<string, WorkItem>();
    const lines: string[] = [];
    for (const id of ids) {
      const found = await findItem(id);
      if (!found) {
        lines.push(`${id}: not found`);
        continue;
      }
      byId.set(id, found.item);
    }
    const eligible: WorkItem[] = [];
    for (const id of ids.filter((x) => byId.has(x))) {
      const item = byId.get(id)!;
      // Gathering offers features and initiatives; a loose task graduates only when the owner named it.
      if (isUnit(item.kind) && !named.has(id)) {
        lines.push(`${id}: not eligible (a loose task graduates only when the owner names it)`);
        continue;
      }
      // Readiness reads the item's own children (partOf-scoped, like task_query), never the whole-domain list.
      const r = readinessOf(item, [item, ...(await getChildren(item.domain as string, id))]);
      const running = r.ready ? threadRunningCheckFor(wolfDen)?.(id, ctx.conversationId) : undefined;
      if (running) {
        lines.push(`${id}: not eligible (${THREAD_RUNNING_MESSAGE}: ${running}); offer it again once the thread is idle`);
        continue;
      }
      if (r.ready) eligible.push(item);
      else lines.push(`${id}: not eligible (${r.reason})`);
    }
    // Distill in parallel, a few at a time; a failed item is dropped and reported.
    const previews = new Map<string, GraduationPreview>();
    // The workers share `next` on purpose: `next++` runs synchronously between awaits, so each item is taken exactly once.
    // Three at a time here (model distill calls); the console graduates two at a time (hub writes).
    let next = 0;
    const worker = async () => {
      while (next < eligible.length) {
        const item = eligible[next++];
        const [res] = await Promise.allSettled([previewWithRetry(item.id as string, ctx.conversationId)]);
        if (res.status === "rejected") lines.push(`${item.id}: could not be prepared (${res.reason instanceof Error ? res.reason.message : res.reason})`);
        else if (res.value.blocked) lines.push(`${item.id}: blocked (${res.value.blocked})`);
        else previews.set(item.id as string, res.value);
      }
    };
    await Promise.all(Array.from({ length: Math.min(GRAD_PREVIEW_PARALLEL, eligible.length) }, worker));
    const ready = eligible.filter((i) => previews.has(i.id as string)).sort((a, b) => kindRank(a.kind) - kindRank(b.kind) || finishedAt(b) - finishedAt(a));
    if (!ready.length) return text(`Nothing to offer the owner.\n${lines.join("\n")}`, true);

    if (!(await canAsk(ctx))) {
      const out: string[] = [];
      for (const item of ready) {
        const p = previews.get(item.id as string)!;
        try {
          const { requestId, existing } = await fileRequest(item.id as string, {
            kind: "graduate",
            preview: { contributions: p.contributions, ...(p.summary ? { summary: p.summary } : {}) },
          });
          out.push(queuedText(requestId, existing, item.id as string, `${p.contributions.length} contributions`));
        } catch (err) {
          out.push(`${item.id}: request failed, the owner has not been asked: ${err instanceof Error ? err.message : err}`);
        }
      }
      return text([...out, ...lines].join("\n"));
    }
    const card: Card = pagedCard({
      tool: "task_graduate",
      title: `Graduate ${ready.length} item${ready.length === 1 ? "" : "s"}?`,
      meta: { wolf: wolfName, via: "card" },
      fields: [
        {
          id: "picked",
          kind: "multi",
          label: "Pick the ones to graduate into the knowledge base",
          options: ready.map((i) => {
            const p = previews.get(i.id as string)!;
            return {
              value: i.id as string,
              label: i.title,
              description: oneLine(p.summary ?? `${p.contributions.length} contributions`),
              href: `/work/${i.id}?view=graduation&wolf=${encodeURIComponent(wolfName)}`,
            };
          }),
          min: 0,
        },
      ],
    });
    const idList = ready.map((i) => i.id).join(", ");
    return {
      content: [
        {
          type: "text",
          text: `Asked the owner which of ${idList} to graduate (one card). Your turn ends here. When they answer, call task_graduate once more with ids [${idList}] and reconcile: true.${lines.length ? `\nNot offered:\n${lines.join("\n")}` : ""}`,
        },
      ],
      card,
    };
  }

  type TaskDoneArgs = { confirm?: boolean; bindNext?: boolean; id?: string; ids?: string[] };

  /** task_done: one id or several (`ids`), default the bound task. */
  async function taskDone(ctx: ToolContext, args: TaskDoneArgs): Promise<ToolResult> {
    const binding = await readBinding(ctx);
    const wanted = [...new Set([...(args.ids ?? []), ...(args.id ? [args.id] : [])].filter((x) => typeof x === "string" && x))];
    if (!wanted.length) {
      if (!binding) return { content: [{ type: "text", text: "No task bound. Use task_bind first." }], isError: true };
      wanted.push(binding.taskId);
    }
    // Bound to a finished feature: nothing to ship, it waits for graduation.
    if (binding && binding.featureId === binding.taskId && wanted.includes(binding.taskId)) {
      return {
        content: [
          {
            type: "text",
            text: `Bound to the feature ${binding.taskId}, not to a task. It is ready to graduate when all its tasks are done: use task_graduate.`,
          },
        ],
        isError: true,
      };
    }
    // Titles are read once, before anything ships: the gate's card and the ship reply's checklist both reuse them.
    const titleCache = new Map<string, string>();
    const titleOf = async (id: string): Promise<string> => {
      // A hub error here must not skip the card: the id stands in for the title.
      if (!titleCache.has(id)) titleCache.set(id, (await findItem(id).catch(() => null))?.item.title ?? id);
      return titleCache.get(id)!;
    };
    let verdict: GateVerdict;
    try {
      verdict = await shipGate(ctx, args, wanted, titleOf);
    } catch (err) {
      // Nothing ships when the gate itself failed: the model is told, and a retry runs the gate again.
      return {
        content: [
          {
            type: "text",
            text: `Not shipped: could not check whether to ask the owner (${err instanceof Error ? err.message : String(err)}). Nothing was shipped; call task_done again.`,
          },
        ],
        isError: true,
      };
    }
    if (verdict.hold) return verdict.hold;
    for (const id of verdict.ship) await titleOf(id);
    const blocks: string[] = [];
    let failed = 0;
    for (const id of verdict.ship) {
      const r = await shipOne(ctx, args, id, binding);
      if (r.isError) failed++;
      blocks.push(r.content.map((c) => (c as { text?: string }).text ?? "").join("\n"));
    }
    if (verdict.ship.length && failed < verdict.ship.length) {
      if (
        await touchesConsole(
          ctx.cwd,
          ctx.wolfName,
          verdict.ship.map((id) => titleCache.get(id) ?? id),
        )
      )
        blocks.push(SHIP_UI_CHECKLIST);
    }
    if (verdict.notShipped.length) blocks.push(verdict.notShipped.map((id) => `Not shipped: ${id} (the user did not select it)`).join("\n"));
    return { content: [{ type: "text", text: blocks.join("\n\n") }], ...(failed && failed === verdict.ship.length ? { isError: true } : {}) };
  }

  // ── Cache: sections read sync, tools write async ────────────────────────
  interface TaskCache {
    task: WorkItem;
    parent?: WorkItem;
    siblings?: WorkItem[];
    /** The working document (plan + Record), as of the last refresh. */
    body?: string;
    /** The feature's Record (shared by its tasks), rendered for the context. */
    featureRecord?: string;
    /** The bound item is done and waits for a manual graduation (a finished feature or loose task). */
    ready?: boolean;
    fetchedAt?: number;
  }

  // One cache file per bound work item, not per wolf: conversations bound to different items (home, feature threads)
  // each read and refresh their own.
  function cachePath(workId: string): string {
    return join(wolfDen, "factory", "task-cache", `${workId.replace(/[^A-Za-z0-9._-]/g, "_")}.json`);
  }

  function readCache(workId: string): TaskCache | null {
    try {
      return JSON.parse(require("fs").readFileSync(cachePath(workId), "utf-8"));
    } catch {
      return null;
    }
  }

  // The pre-per-item cache was one file per wolf: nothing reads it any more, remove it once.
  try {
    require("fs").unlinkSync(join(wolfDen, "factory", "task-cache.json"));
  } catch {
    /* none */
  }

  // Bumped by clearCache: a writeCache that started before an unbind must not leave its file behind.
  const cacheGeneration = new Map<string, number>();
  const generationOf = (id: string) => cacheGeneration.get(id) ?? 0;

  async function writeCache(task: WorkItem): Promise<void> {
    const generation = generationOf(task.id as string);
    const dir = dirname(cachePath(task.id as string));
    await mkdir(dir, { recursive: true });
    let parent: WorkItem | undefined;
    let siblings: WorkItem[] | undefined;
    let body: string | undefined;
    let featureRecord: string | undefined;
    try {
      body = (await client.getWithBody(task.id as string)).body ?? "";
    } catch {
      /* best effort: the section just omits the document */
    }
    if (task.partOf) {
      try {
        parent = await client.get(task.partOf as string);
        siblings = await client.query({ domain: task.domain as string, partOf: task.partOf as string });
        if (isDeliverable(parent.kind)) {
          const f = await client.getWithBody(parent.id as string);
          featureRecord = renderFeatureRecord(parent.title, f.body ?? "") || undefined;
          if (appendMode)
            try {
              const open = (siblings ?? []).filter((k) => k.id !== task.id && !(k as { archived?: boolean }).archived && !isDoneStage(k.stage)).slice(0, 5);
              const tasks = await Promise.all(
                open.map(async (k) => ({
                  id: k.id as string,
                  title: k.title,
                  stage: k.stage as string,
                  body: (await client.getWithBody(k.id as string).catch(() => null))?.body ?? "",
                })),
              );
              const rest = (siblings ?? [])
                .filter((k) => k.id !== task.id && !open.includes(k))
                .map((k) => ({ id: k.id as string, title: k.title, stage: k.stage as string }));
              featureRecord = renderFeatureView({ title: parent.title, body: f.body ?? "" }, [...tasks, ...rest], task.id as string) || undefined;
            } catch {
              /* the feature Record alone */
            }
        }
      } catch {
        /* best effort */
      }
    }
    let ready = false;
    try {
      const all = isDeliverable(task.kind)
        ? [task, ...(await client.query({ domain: task.domain as string, partOf: task.id as string }))]
        : [task, ...(parent ? [parent] : [])];
      ready = readyToGraduate(task, all);
    } catch {
      /* advisory */
    }
    if (generationOf(task.id as string) !== generation) return; // unbound while we were fetching
    await writeFile(
      cachePath(task.id as string),
      JSON.stringify({ task, parent, siblings, body, featureRecord, ready, fetchedAt: Date.now() } satisfies TaskCache),
    );
    // clearCache can land between the check above and the write finishing: remove what that left behind.
    if (generationOf(task.id as string) !== generation) clearFile(task.id as string);
  }

  /** Sections render synchronously from the cache. The Record changes behind
   *  our back (memory rewrites it), so each render schedules a refresh: the
   *  agent sees it one turn later at the latest. */
  const refreshing = new Set<string>();
  /** Items whose fetch failed (deleted, 404, offline): not retried before this time. */
  const refreshBackoff = new Map<string, number>();
  const REFRESH_BACKOFF_MS = 60_000;
  function refreshCacheSoon(cached: TaskCache | { task: { id: string }; fetchedAt?: undefined }): void {
    const id = cached.task.id as string;
    if (refreshing.has(id) || Date.now() - (cached.fetchedAt ?? 0) < 10_000 || (refreshBackoff.get(id) ?? 0) > Date.now()) return;
    refreshing.add(id);
    client
      .get(id)
      .then((task) => {
        refreshBackoff.delete(id);
        return writeCache(task);
      })
      .catch(() => {
        refreshBackoff.set(id, Date.now() + REFRESH_BACKOFF_MS);
      })
      .finally(() => {
        refreshing.delete(id);
      });
  }

  function clearFile(workId: string): void {
    try {
      require("fs").unlinkSync(cachePath(workId));
    } catch {
      /* ok */
    }
  }
  function clearCache(workId: string): void {
    cacheGeneration.set(workId, generationOf(workId) + 1);
    clearFile(workId);
  }

  // ── API helpers ─────────────────────────────────────────────────────────
  async function findItem(id: string): Promise<{ item: WorkItem; domain: string } | null> {
    try {
      const item = await client.get(id);
      return { item, domain: item.domain as string };
    } catch (e) {
      const x = e as { status?: number; code?: string };
      if (x.status === 404 || x.code === "not_found") return null; // only a real "no such item" is null; other errors reach the caller
      throw e;
    }
  }

  async function getChildren(domain: string, parentId: string): Promise<WorkItem[]> {
    return client.query({ domain, partOf: parentId });
  }

  /**
   * A feature and every child it has, or undefined when the hub did not answer for either (error, timeout, or an answer served from the
   * local work copy). A partial list must never reach othersDone or the next-sibling pick: callers say "couldn't check siblings".
   */
  async function featureWithChildren(domain: string, parentId: string): Promise<{ parent: WorkItem; children: WorkItem[] } | undefined> {
    const before = client.copyServes;
    try {
      const parent = await client.get(parentId);
      const children = await getChildren(domain, parentId);
      if (client.copyServes !== before) return undefined;
      return { parent, children };
    } catch {
      return undefined;
    }
  }
  const SIBLINGS_UNKNOWN =
    "Couldn't check the siblings (the hub did not answer), so no next task was bound and the feature is not declared complete. Run task_query to see what is left.";

  async function getParent(domain: string, item: WorkItem): Promise<WorkItem | null> {
    if (!item.partOf) return null;
    try {
      return await client.get(item.partOf as string);
    } catch {
      return null;
    }
  }

  /** The bound item as the heads-up line names it. */
  function boundRef(binding: ActiveBinding | null): { id: string; title?: string } | null {
    if (!binding) return null;
    const cached = readCache(binding.taskId);
    return { id: binding.taskId, title: cached?.task.id === binding.taskId ? cached.task.title : undefined };
  }

  // ── Graduation: preview first, send only on the owner's yes ─────────────
  function graduationRoots(): KbRoots | null {
    if (config.kbRoots) return config.kbRoots;
    const kbBase = env.KB_BASE;
    const kbOps = env.KB_OPS;
    return kbBase && kbOps ? { kbBase, opsRoot: kbOps, denLocal: join(wolfDen, "kb") } : null;
  }
  function graduationEngine(): Engine {
    if (config.engine) return config.engine();
    const t = context.modelTable ?? loadModelTable({ env }).table;
    const apiKey = t.tiers.smart.provider === "anthropic" ? env.ANTHROPIC_API_KEY : undefined;
    return createEngine({
      provider: t.tiers.smart.provider,
      ...(apiKey ? { apiKey } : {}),
      defaultModel: t.tiers.smart.model,
      steps: engineSteps(t),
    });
  }

  /** Graduation folds this wolf's pending pool observations for the item and its tasks into the Record first. */
  const appendMode = config.workLog !== "fold";
  const workStoreNow = (): WorkRecordStore | undefined => {
    // Unconfigured → no store, so the drain reports "no Work API" instead of a per-call failure.
    // Flags off (fold): as at the base, no context.env means no explicit store. The process-env fallback is append-mode only.
    const who = wolfWorkIdentity(context.env ?? process.env, context.wolfName);
    const explicit = context.env || appendMode ? new HttpWorkRecordStore(who.endpoint, who.token, undefined, who.wolf) : undefined;
    return config.workStore ?? (explicit?.configured ? explicit : undefined);
  };
  const drain = (workIds: string[]) =>
    drainWorkObservations({
      wolfDen,
      engine: graduationEngine(),
      workStore: workStoreNow(),
      workIds,
      workLog: config.workLog,
      wolfName,
      ...(config.subagentMemory === "on" ? { poolLock: true } : {}),
      ...(config.drainTimeoutMs ? { timeoutMs: config.drainTimeoutMs } : {}),
    });

  // ── memory.workLog: append — the task's log is flushed, then distilled into its feature (never fails the caller) ──
  /** Force-drain one item's pending log observations. */
  async function flushLog(id: string): Promise<void> {
    if (!appendMode) return;
    try {
      await drain([id]);
    } catch (err) {
      console.warn("[tasks] work log flush failed:", err instanceof Error ? err.message : String(err));
    }
  }
  async function distillTask(id: string, kind: unknown): Promise<void> {
    if (!appendMode || !isUnit(kind)) return;
    const store = workStoreNow();
    if (!store) return;
    try {
      const r = await distillTaskToFeature({ store, engine: graduationEngine(), taskId: id, src: wolfName });
      if (!r.ok) console.warn("[tasks] ship distill failed:", r.reason);
    } catch (err) {
      console.warn("[tasks] ship distill failed:", err instanceof Error ? err.message : String(err));
    }
  }

  /** Final feature pass: catch-up distills, then one tidy of the feature's Record. Append mode only; never fails the caller. */
  async function finalPass(featureId: string): Promise<void> {
    if (!appendMode) return;
    const store = workStoreNow();
    if (!store) return;
    try {
      const r = await runFinalPass({ client: client.withTimeout(GRADUATION_TIMEOUT_MS), store, engine: graduationEngine(), featureId, src: wolfName });
      if (!r.ok) console.warn("[tasks] final pass failed:", r.reason);
    } catch (err) {
      console.warn("[tasks] final pass failed:", err instanceof Error ? err.message : String(err));
    }
  }

  /** Ship an item and fold it into its feature's ## Outcomes (a failed rollup never blocks the ship). Append mode: flush first, distill after; a feature gets its final pass. */
  const ship = async (id: string) => {
    await flushLog(id);
    const item = await shipAndRollup(client, id, rollupToParent);
    await distillTask(id, item.kind);
    if (isDeliverable(item.kind)) await finalPass(id);
    return item;
  };
  /** Move an item to a stage. Archiving is the owner's call: it only flushes and distills (as before), the caller files the request. */
  const stageItem = async (id: string, to: string) => {
    if (to === "archived") {
      await flushLog(id);
      const item = await client.get(id);
      await distillTask(id, item.kind);
      return item;
    }
    return client.stage(id, to);
  };

  const ID_NOTE = " Optional id: act on that item instead of the bound one (the reply then warns that it is not the bound item).";

  // Completion lookups are cached ~10 s per id; an error or timeout is never cached and never reads as complete.
  const COMPLETION_TTL_MS = 10_000;
  const completionCache = new Map<string, { at: number; title: string | null }>();
  completionChecks.set(wolfDen, {
    forget: (id) => {
      completionCache.delete(id);
    },
    check: async (id) => {
      const hit = completionCache.get(id);
      if (hit && Date.now() - hit.at < COMPLETION_TTL_MS) return hit.title;
      try {
        const item = await client.get(id);
        // Archived/graduated, or a task/issue/spike that shipped: complete (a finished feature waits bound for graduation).
        const title = (item as { archived?: boolean }).archived === true || item.graduated || (isUnit(item.kind) && isComplete(item)) ? item.title : null;
        completionCache.set(id, { at: Date.now(), title });
        return title;
      } catch {
        return null; // unreachable, timed out or deleted: not known to be complete
      }
    },
  });
  const forgetCompletion = (id: string) => completionChecks.get(wolfDen)?.forget(id);

  // The same wiring serves wolfd's graduate routes (the console's Graduate button): see graduation.ts.
  const graduation = createGraduation({
    client: client.withTimeout(GRADUATION_TIMEOUT_MS),
    fileRequest: (id, body) => fileRequest(id, body),
    wolfDen,
    wolfName,
    roots: graduationRoots,
    engine: graduationEngine,
    drain,
    ship,
    forget: forgetCompletion,
    threadRunning: () => threadRunningCheckFor(wolfDen),
    onGraduated: (id) => {
      void memoryActionsFor(wolfDen)
        ?.promoteForFeature?.(id)
        ?.catch(() => {});
    },
    ...(appendMode ? { finalPass } : {}),
  });
  registerGraduationActions(wolfDen, graduation.actions);

  /** Unbind everyone else on a just-shipped task. Never throws: the caller reports a failure apart from the ship. */
  async function unbindOthersOf(ctx: BindingScope, id: string, title: string): Promise<string> {
    forgetCompletion(id);
    try {
      const { root } = await resolveBindingRoot(ctx);
      createFocusStore(wolfDen).complete({ workIds: [id], title, id, exceptThread: threadOfConversation(wolfDen, root) });
      return "";
    } catch (err) {
      return `\nShipped, but unbinding the other conversations bound to it failed: ${err instanceof Error ? err.message : err}`;
    }
  }

  /** Ship `id` (no confirmation here: the caller gated it). The bound task also advances the binding. */
  async function shipOne(ctx: ToolContext, args: { bindNext?: boolean }, id: string, binding: ActiveBinding | null): Promise<ToolResult> {
    if (id !== binding?.taskId) {
      try {
        const shippedOther = await ship(id);
        const unbindNote = await unbindOthersOf(ctx, id, shippedOther.title);
        // Shipped in order, so the last id of a batch sees every earlier one complete and carries the marker.
        const parentId = shippedOther.partOf as string | undefined;
        let marker = "";
        if (parentId) {
          const fam = await featureWithChildren(shippedOther.domain as string, parentId);
          if (!fam) marker = `\n${SIBLINGS_UNKNOWN}`;
          else if (isDeliverable(fam.parent.kind) && othersDone([fam.parent, ...fam.children], parentId, id)) marker = `\n${featureCompleteLine(parentId)}`;
        }
        return {
          content: [{ type: "text", text: heads(shippedLine(id) + marker, { id: id, title: shippedOther.title }, boundRef(binding)) + unbindNote }],
        };
      } catch (err) {
        return failed(err);
      }
    }
    if (!binding) return { content: [{ type: "text", text: "No task bound. Use task_bind first." }], isError: true };
    try {
      // Ship the task
      await ship(binding.taskId);

      const found = await findItem(binding.taskId);
      const result: string[] = [shippedLine(binding.taskId)];
      let lastOfFeature: string | undefined;

      // Find next sibling if requested; with none left, stay on the finished
      // feature (or on the finished loose task) until it is graduated.

      const fam = found?.item.partOf ? await featureWithChildren(binding.domain, found.item.partOf as string) : undefined;
      const siblingsUnknown = !!found?.item.partOf && !fam;
      const parentItem = fam?.parent;
      const all = fam ? [fam.parent, ...fam.children] : [];
      const realFeature = parentItem && isDeliverable(parentItem.kind) ? parentItem : undefined;
      const shippedItem = await client.get(binding.taskId);
      const unbindNote = await unbindOthersOf(ctx, binding.taskId, shippedItem.title);
      if (unbindNote) result.push(unbindNote.trim());
      if (siblingsUnknown) {
        result.push(SIBLINGS_UNKNOWN);
      } else if (!realFeature) {
        // A shipped loose task is complete: nobody stays bound to it. Graduating it is still the owner's call.
        if (readyToGraduate(shippedItem, all)) {
          result.push(
            `🎓 "${shippedItem.title}" is done and ready to graduate on its own (task_graduate files an approval request; the owner decides). Make ONE light offer to graduate it, expecting "no" (there is often more to do in the feature). Never graduate on your own.`,
          );
        }
        if (await clearBinding(ctx)) clearCache(binding.taskId);
        else result.push(STAYS_BOUND);
      } else {
        if (othersDone(all, realFeature.id as string, binding.taskId)) lastOfFeature = realFeature.id as string;
        const openLeft = all.find((s) => s.partOf === realFeature.id && s.id !== binding.taskId && s.archived !== true && !isComplete(s));
        const next = args.bindNext !== false ? openLeft : undefined;
        if (next) {
          const refused = await writeBinding(ctx, next.id, binding.domain, await recordFeatureId(client, next));
          if (refused) {
            // Nothing was written: don't leave the binding on the finished item.
            if (await clearBinding(ctx)) {
              clearCache(binding.taskId);
              result.push(`Not bound to next [${next.id}]: ${refused} Unbound.`);
            } else result.push(`Not bound to next [${next.id}]: ${refused} ${STAYS_BOUND}`);
          } else {
            await writeCache(next);
            await syncFeatureStage(client, next).catch(() => {});
            result.push(`Bound to next: [${next.id}] ${next.title}`);
          }
        } else if (openLeft) {
          const note = `Not bound to another task (bindNext is off): the feature still has open tasks, e.g. [${openLeft.id}] ${openLeft.title}.`;
          if (await clearBinding(ctx)) {
            clearCache(binding.taskId);
            result.push(note);
          } else result.push(`${note} ${STAYS_BOUND}`);
        } else if (readyToGraduate(realFeature, all)) {
          const refused = await writeBinding(ctx, realFeature.id as string, binding.domain, realFeature.id as string);
          if (refused) {
            if (await clearBinding(ctx)) clearCache(binding.taskId);
            result.push(`Not bound to the feature [${realFeature.id}]: ${refused}`);
            result.push(
              `🎓 All tasks under "${realFeature.title}" are done: it is ready to graduate (task_graduate files an approval request; the owner decides). Make ONE light offer to graduate it, expecting "no" (there is often more to do in the feature). Never graduate on your own.`,
            );
          } else {
            await writeCache(realFeature);
            result.push(
              `🎓 All tasks under "${realFeature.title}" are done: it is ready to graduate (task_graduate files an approval request; the owner decides). Make ONE light offer to graduate it, expecting "no" (there is often more to do in the feature). Never graduate on your own.`,
            );
            result.push(readyBoundReply(realFeature));
          }
        } else if (await clearBinding(ctx)) {
          clearCache(binding.taskId);
          result.push("No more tasks in this feature. Unbound.");
        } else {
          result.push(`No more tasks in this feature. ${STAYS_BOUND}`);
        }
      }

      // The shipped task is complete: say it plainly when this conversation is no longer bound to it.
      const after = await readConversationBinding(ctx);
      if (!after.readOnly && after.binding?.itemId !== binding.taskId) result.splice(1, 0, completeLine(shippedItem.title, binding.taskId));

      if (lastOfFeature) result.splice(1, 0, featureCompleteLine(lastOfFeature));

      return {
        content: [{ type: "text", text: result.join("\n") }],
      };
    } catch (err) {
      return failed(err);
    }
  }

  /** The system-prompt section of a bound item: identical for as long as the binding is, whatever happens to the item. */
  function renderStableHeader(task: WorkItem, parent?: WorkItem): string {
    const lines: string[] = ["## Active Task", ""];
    lines.push(`**${isDeliverable(task.kind) ? "Feature" : "Task"}:** [${task.id}] ${task.title} (kind: ${task.kind})`);
    if (!isDeliverable(task.kind) && parent && (isDeliverable(parent.kind) || isContainer(parent.kind)))
      lines.push(`**Part of ${parent.kind}:** [${parent.id}] ${parent.title}`);
    if (task.successCriteria) lines.push("", `**Success Criteria:** ${task.successCriteria}`);
    lines.push("", "Call task_query {current: true} for the plan, notes and current stage.");
    return lines.join("\n");
  }

  /** The full view task_query {current: true} returns: stage, hierarchy with counts, criteria, the whole working document and the feature Record. */
  function renderFullTask(cached: TaskCache): string {
    const { task, parent, siblings } = cached;
    const lines: string[] = [];
    if (cached.ready) lines.push(readyBoundContext(task), "");
    if (isDeliverable(task.kind)) {
      lines.push(`**Feature:** [${task.id}] ${task.title}`);
      lines.push(`  Stage: ${task.stage}`);
    } else if (parent && (isDeliverable(parent.kind) || isContainer(parent.kind)) && siblings) {
      lines.push(formatHierarchy(parent, siblings, task.id));
    } else {
      lines.push(`**Task:** [${task.id}] ${task.title}`);
      lines.push(`  Stage: ${task.stage}`);
    }
    lines.push(`Kind: ${task.kind}`, `Domain: ${task.domain}`);
    if (task.successCriteria) lines.push("", `**Success Criteria:** ${task.successCriteria}`);
    const doc = cached.body ? renderWorkingDocument(cached.body, undefined, { tail: appendMode }) : "";
    if (doc) {
      lines.push("", "## Working Document (plan + Record)", doc);
      lines.push(
        "The Record is kept up to date by memory from this session's observations; task_update never replaces it. If the document above ends in […] it is clipped: do not write it back with task_update.",
      );
    }
    if (cached.featureRecord && !isDeliverable(task.kind)) lines.push("", cached.featureRecord);
    return lines.join("\n");
  }

  return defineExtension({
    name: "wolfpack-tasks",
    runtimes: ["pi-durable"],

    lifecycle: { stop: () => unregisterGraduationActions(wolfDen, graduation.actions) },

    // Boot-time catch-up for ship distills (append mode, main wolf only): once, in the background, failures swallowed.
    onEngineReady: () => {
      if (!appendMode || isSubagent()) return;
      const store = workStoreNow();
      if (!store) return;
      void sweepPendingDistills({ client: client.withTimeout(GRADUATION_TIMEOUT_MS), store, engine: graduationEngine(), src: wolfName }).catch(() => {});
    },

    sections: [
      // Task tools instructions
      section("task_tools", async (sc) => {
        const domainList = domains.join(", ") || "(none configured)";
        // A subagent never binds: the pi child (env flag) or a task-owned conversation (read-only binding) gets no rules for it.
        const quiet = isSubagent() || (await resolveBindingRoot({ wolfDen, conversationId: sc.conversationId ?? 1, conversation: sc.conversation })).readOnly;
        return `## Task Tools

Available: task_query, task_bind, task_claim, task_release, task_unbind, task_create, task_done, task_note, task_stage, task_graduate

Domains: ${domainList}\n\nWork item IDs: always write the full \`work-<domain>-<id>\` (e.g. \`work-wolfpack-cEg92qS\`), never the bare short id (\`cEg92qS\`). The console renders each full ID as a chip with a hover card (title, stage, parent feature, Open thread), which is how the owner reads them. Write it as plain text or inline code. It is NOT linked inside a fenced code block, a markdown link, a URL or a file name (\`work-wolfpack-cEg92qS.md\`). Write every ID in full, even in lists of several items.${quiet ? "" : `\n\n${BINDING_RULES}\n\n${GRADUATION_RULES}`}`;
      }),

      // Active task section — shows current binding with feature context
      ((): Section => {
        // `peek` is the side-effect-free read the context notice uses between requests: it neither consumes the one-shot
        // "item completed" notice nor fetches from the Work API. Only a real render (`peek` false) does.
        const render = async (sc: SectionContext, peek: boolean): Promise<string> => {
          if (isSubagent()) return "";
          try {
            // Per conversation: a fork shows its lineage's binding, a task conversation its owner's (read-only).
            const { binding, root, readOnly } = await readStoredFull({ wolfDen, conversationId: sc.conversationId ?? 1, conversation: sc.conversation });
            if (!binding?.taskId) {
              // Unbound because its item completed: say so once.
              const notice = readOnly ? null : peekEndedNotice(wolfDen, threadOfConversation(wolfDen, root));
              const text = `## Active Task\n\n${notice ? `${unboundCompleteNotice(notice.title)}\n\n` : ""}${UNBOUND_CONTEXT}\nUse \`task_query\` to see available work.`;
              if (notice && !peek) clearEndedNotice(wolfDen, threadOfConversation(wolfDen, root)); // shown once: removed only now that the text exists
              return text;
            }

            // The cache holds one file per work item: read THIS conversation's.
            const cached = readCache(binding.taskId);
            if (!cached || cached.task.id !== binding.taskId) {
              // Bound without a tool call here (a feature thread is bound when it is created): fill the cache for the next render.
              if (!peek) refreshCacheSoon({ task: { id: binding.taskId } });
              return `## Active Task\n\nBound to ${binding.taskId} (loading...). Use \`task_query\` to refresh.`;
            }

            // Only what is fixed while bound: stage, counts and the Record change under us and would break prompt caching,
            // so wolfd announces them as a short user-turn notice and task_query {current: true} returns them in full.
            if (!peek) refreshCacheSoon(cached);
            return renderStableHeader(cached.task, cached.parent);
          } catch (err) {
            return `## Active Task\n\nError: ${err instanceof Error ? err.message : err}`;
          }
        };
        // Frozen: a rebind or unbind reaches the model as a "Context update" notice (call task_query {current: true}).
        return section("active_task", (sc) => render(sc, false), { frozen: true, peek: (sc) => render(sc, true) });
      })(),
    ],

    tools: [
      // ─── task_bind ───────────────────────────────────────────────────────
      defineTypedTool({
        name: "task_bind",
        description:
          "Bind to the task/issue/spike you are working on. Do it BEFORE you start: the bound item decides where what you learn is kept (its feature's Record, not den topics). " +
          "One bound item per session; call it again to switch.",
        parameters: Type.Object({
          id: routeField("task_bind", "id", "Work item ID to bind to"),
        }),
        async execute(args: { id: string }, ctx: ToolContext): Promise<ToolResult> {
          if (isSubagent()) return { content: [{ type: "text", text: SUBAGENT_NO_BIND }], isError: true };
          if ((await resolveBindingRoot(ctx)).readOnly) return { content: [{ type: "text", text: TASK_CONV_NO_BIND }], isError: true };
          const found = await findItem(args.id);
          if (!found) {
            return {
              content: [{ type: "text", text: `Task ${args.id} not found in subscribed domains.` }],
              isError: true,
            };
          }

          const { item, domain } = found;

          // (the hub refuses it). Containers and notes cannot be bound.
          const role = roleOfWorkKind(item.kind);
          if (role !== "unit" && role !== "deliverable") {
            return {
              content: [{ type: "text", text: `Cannot bind to ${item.kind}. Use task_bind on units (tasks, issues, spikes) or deliverables (features).` }],
              isError: true,
            };
          }

          // The role decides, not the kind name. Only units start work (claim); a deliverable binds locally and is never claimed
          const refused = await writeBinding(ctx, item.id, domain, await recordFeatureId(client, item));
          if (refused) return { content: [{ type: "text", text: refused }], isError: true };
          await writeCache(item);
          // A deliverable follows its units into build
          if (role === "unit") await syncFeatureStage(client, item).catch(() => {});

          return {
            content: [
              {
                type: "text",
                text: `Bound to: [${item.id}] ${item.title}\nStage: ${item.stage}\n${item.successCriteria ? `Success: ${item.successCriteria}` : ""}`,
              },
            ],
          };
        },
      }),

      // ─── task_claim / task_release (hub) ─────────────────────────────────
      defineTypedTool({
        name: "task_claim",
        description:
          "Start a unit (task, issue, spike) assigned to you on the hub: an item in the ready phase moves to in_build. Another wolf's item is refused by the reassign gate; features and containers cannot be started. Needs a configured hub. Does not bind; use task_bind for that.",
        parameters: Type.Object({ id: routeField("task_claim", "id", "Work item ID to claim") }),
        async execute(args: { id: string }): Promise<ToolResult> {
          if (isSubagent()) return text(SUBAGENT_NO_BIND, true);
          const h = hubFor();
          if ("error" in h) return text(h.error, true);
          try {
            const item = await h.client.start(args.id);
            return text(`Claimed ${args.id}${item?.stage ? ` (stage: ${item.stage})` : ""}.`);
          } catch (err) {
            // A non-assignee changes nothing: the hub files an assign request for the owner, and this says so.
            const rid = err instanceof WorkRefusedError && err.code === "not_assignee" ? err.details?.requestId : undefined;
            if (typeof rid === "string")
              return text(`${args.id} is not assigned to you, so it was not started. Asked the owner to assign it to you: request ${rid}. ${QUEUE_TAIL}`, true);
            return text(hubErrorText(err, args.id, h.url, h.key), true);
          }
        },
      }),

      defineTypedTool({
        name: "task_release",
        description:
          "Release a work item you claimed on the hub, so another wolf can take it. Needs a configured hub. Does not unbind; use task_unbind for that.",
        parameters: Type.Object({ id: routeField("task_release", "id", "Work item ID to release") }),
        async execute(args: { id: string }): Promise<ToolResult> {
          if (isSubagent()) return text(SUBAGENT_NO_BIND, true);
          const h = hubFor();
          if ("error" in h) return text(h.error, true);
          try {
            await h.client.release(args.id);
            return text(`Released ${args.id}.`);
          } catch (err) {
            return text(hubErrorText(err, args.id, h.url, h.key), true);
          }
        },
      }),

      // ─── task_unbind ─────────────────────────────────────────────────────
      defineTypedTool({
        name: "task_unbind",
        description: "Unbind from the current task without shipping it.",
        parameters: Type.Object({}),
        async execute(_args: unknown, ctx: ToolContext): Promise<ToolResult> {
          if (isSubagent()) return { content: [{ type: "text", text: SUBAGENT_NO_BIND }], isError: true };
          if ((await resolveBindingRoot(ctx)).readOnly) return { content: [{ type: "text", text: TASK_CONV_NO_BIND }], isError: true };
          const binding = await readBound(ctx);
          if (!binding) {
            return {
              content: [{ type: "text", text: "No task currently bound." }],
            };
          }

          void flushLog(binding.taskId); // append mode: the log is complete when the binding ends (fire-and-forget)
          await clearBinding(ctx);
          clearCache(binding.taskId);
          return {
            content: [{ type: "text", text: `Unbound from ${binding.taskId}.` }],
          };
        },
      }),

      // ─── task_query ──────────────────────────────────────────────────────
      defineTypedTool({
        name: "task_query",
        description:
          'Query work items across subscribed domains (parents and children). current: true returns the bound task in full (stage, hierarchy, criteria, plan, Record). kind: "feature" with open: true lists the open features to pick a partOf parent.',
        parameters: Type.Object({
          domain: Type.Optional(Type.String({ description: "Filter to specific domain" })),
          kind: Type.Optional(Type.String({ description: "Filter by kind: initiative, feature, task, issue, spike" })),
          stage: Type.Optional(routeField("task_query", "stage", "Filter by stage")),
          id: Type.Optional(routeField("task_query", "id", "Get specific item with its context")),
          depth: Type.Optional(Type.Number({ description: "Include children to this depth (default: 1)" })),
          current: Type.Optional(Type.Boolean({ description: "Return the bound task in full; other filters are ignored" })),
          open: Type.Optional(Type.Boolean({ description: "Leave out finished items" })),
        }),
        async execute(
          args: {
            domain?: string;
            kind?: string;
            stage?: string;
            id?: string;
            depth?: number;
            current?: boolean;
            open?: boolean;
          },
          ctx: ToolContext,
        ): Promise<ToolResult> {
          if (args.current) {
            const binding = await readBound(ctx);
            if (!binding) {
              return {
                content: [{ type: "text", text: "No task currently bound." }],
              };
            }

            const found = await findItem(binding.taskId);
            if (!found) {
              return {
                content: [{ type: "text", text: `Bound task ${binding.taskId} not found.` }],
                isError: true,
              };
            }

            const { item } = found;
            // Fresh, not the section cache: this is the full current state.
            try {
              await writeCache(item);
            } catch {
              /* fall through to whatever is cached */
            }
            const cached = readCache(item.id as string);
            if (cached) return { content: [{ type: "text", text: `ID: ${item.id}\n${renderFullTask(cached)}` }] };
            return {
              content: [
                {
                  type: "text",
                  text: `ID: ${item.id}\nTitle: ${item.title}\nKind: ${item.kind}\nStage: ${item.stage}\nDomain: ${binding.domain}\n${item.successCriteria ? `Success: ${item.successCriteria}` : ""}`,
                },
              ],
            };
          }
          client.copyNote = undefined;
          const targetDomains = args.domain ? [args.domain] : domains;
          const depth = args.depth ?? 1;
          const results: string[] = [];
          const binding = await readBound(ctx);

          for (const domain of targetDomains) {
            if (!domains.includes(domain)) continue;

            try {
              // Specific item lookup
              if (args.id) {
                const found = await findItem(args.id);
                if (!found || found.domain !== domain) continue;

                const item = found.item;
                const lines: string[] = [`## ${domain}`, ""];

                // Get parent context
                if (item.partOf) {
                  const parent = await getParent(domain, item);
                  if (parent) {
                    lines.push(`Parent: ${formatWorkItem(parent)}`);
                    lines.push("");
                  }
                }

                lines.push(`${formatWorkItem(item, item.id === binding?.taskId)}`);

                // Get children
                if (depth > 0) {
                  const children = await getChildren(domain, item.id);
                  if (children.length > 0) {
                    lines.push("");
                    lines.push("Children:");
                    for (const child of children) {
                      lines.push(`  ${formatWorkItem(child, child.id === binding?.taskId)}`);
                    }
                  }
                }

                results.push(lines.join("\n"));
                continue;
              }

              const queried = await client.query({
                domain,
                ...(args.kind ? { kind: args.kind } : {}),
                ...(args.stage ? { stage: args.stage } : {}),
              });
              const items = args.open ? queried.filter((i) => !isComplete(i)) : queried;

              if (items.length === 0) continue;

              const lines: string[] = [`## ${domain}`, ""];

              // Group by parent (features/initiatives)
              const topLevel = items.filter((i) => !i.partOf || !items.find((p) => p.id === i.partOf));

              for (const item of topLevel) {
                lines.push(formatWorkItem(item, item.id === binding?.taskId));

                // Show children if depth > 0
                if (depth > 0) {
                  const children = items.filter((i) => i.partOf === item.id);
                  for (const child of children) {
                    lines.push(`  ${formatWorkItem(child, child.id === binding?.taskId)}`);
                  }
                }
              }

              results.push(lines.join("\n"));
            } catch (err) {
              results.push(`## ${domain}\nError: ${err instanceof Error ? err.message : err}`);
            }
          }

          if (results.length === 0) {
            return {
              content: [{ type: "text", text: "No work items found matching query." }],
            };
          }

          return {
            content: [{ type: "text", text: results.join("\n\n") + (client.copyNote ? `\n\n${client.copyNote}` : "") }],
          };
        },
      }),

      // ─── task_create ─────────────────────────────────────────────────────
      defineTypedTool({
        name: "task_create",
        description:
          'Create a work item, or several with items (created in order, nothing bound, one reply line each; partOf "$0" names an earlier item). Tasks under a feature should name the tasks that must finish first in dependsOn (full ids, or "$n" for an earlier batch item; none if nothing blocks it); task_link adds links later. Tasks/issues/spikes default to the bound task\'s feature if partOf is not specified. ' +
          "PARENT MUST BE IN THE SAME DOMAIN as the new item — a task in one domain cannot sit under a feature in another. " +
          "If no fitting feature exists in that domain, OMIT partOf and the item lands in the domain's Inbox. " +
          "Pick domain by SUBJECT: a code change to a skill belongs to the domain that owns the code, even if the skill is about something else. " +
          "Under a feature the item always takes the feature's assignee (an `assignee` that differs is ignored, and the reply says so). A loose item (no partOf, or the Inbox) can be created only for yourself; only the owner can give one to another wolf.",
        parameters: Type.Object({
          kind: Type.Optional(routeField("task_create", "kind", "Type: initiative, feature, task, issue, spike")),
          assignee: Type.Optional(
            routeField(
              "task_create",
              "assignee",
              "Wolf to assign a loose item to (default: you). Ignored under a feature for a wolf (the feature's assignee wins); the owner can create for anyone.",
            ),
          ),
          domain: Type.Optional(routeField("task_create", "domain", `Domain: ${formatDomainChoices(listSubscribedDomains())}`)),
          title: Type.Optional(routeField("task_create", "title", "Short title")),
          partOf: Type.Optional(routeField("task_create", "partOf", "Parent work item ID")),
          dependsOn: Type.Optional(Type.Array(Type.String(), { description: "Work ids that must finish first (depends_on links)" })),
          successCriteria: Type.Optional(routeField("task_create", "successCriteria", "Done condition (required for tasks)")),
          standing: Type.Optional(
            routeField("task_create", "standing", "Initiatives only: never completes; it keeps gaining features (e.g. a new week each week)"),
          ),
          bind: Type.Optional(
            Type.Boolean({
              description:
                "Bind the new item (task/issue/spike) so what you learn goes to its Record. Default: true when nothing is bound and the item is assigned to you, else false.",
            }),
          ),
          items: Type.Optional(
            Type.Array(
              Type.Object({
                kind: Type.String(),
                domain: Type.String(),
                title: Type.String(),
                assignee: Type.Optional(Type.String()),
                partOf: Type.Optional(Type.String({ description: 'Parent ID, or "$0", "$1"... for an earlier item of this batch' })),
                successCriteria: Type.Optional(Type.String()),
                standing: Type.Optional(Type.Boolean()),
                dependsOn: Type.Optional(Type.Array(Type.String(), { description: 'Blocker IDs, or "$0", "$1"... for earlier items of this batch' })),
              }),
              {
                description:
                  "Batch: create several items in order instead of the top-level fields. Binds nothing; one reply line per item; a failure keeps the earlier items.",
              },
            ),
          ),
        }),
        async execute(
          args: {
            kind?: string;
            domain?: string;
            title?: string;
            partOf?: string;
            dependsOn?: string[];
            successCriteria?: string;
            standing?: boolean;
            bind?: boolean;
            assignee?: string;
            items?: Array<{
              kind: string;
              domain: string;
              title: string;
              assignee?: string;
              partOf?: string;
              dependsOn?: string[];
              successCriteria?: string;
              standing?: boolean;
            }>;
          },
          ctx: ToolContext,
        ): Promise<ToolResult> {
          type One = {
            kind: string;
            domain: string;
            title: string;
            partOf?: string;
            successCriteria?: string;
            standing?: boolean;
            bind?: boolean;
            assignee?: string;
          };
          const createOne = async (args: One, batch: boolean): Promise<ToolResult> => {
            if (!domains.includes(args.domain)) {
              return {
                content: [{ type: "text", text: `Not subscribed to domain: ${args.domain}` }],
                isError: true,
              };
            }

            // Default partOf to bound task's workspace (its feature) for tasks/issues/spikes.
            let partOf = args.partOf;
            if (!partOf && isUnit(args.kind)) {
              const binding = await readBound(ctx);
              if (binding) {
                const boundTask = await findItem(binding.taskId);
                if (boundTask?.item.partOf) {
                  partOf = boundTask.item.partOf;
                }
              }
            }

            // Cross-domain guard: parent must be in the same domain as the new
            // item. The server enforces this (placementError), but failing fast
            // here gives a clearer error AND prevents the bound-feature default
            // from silently misparenting a task under a feature in another domain.
            if (partOf) {
              const parent = await findItem(partOf);
              if (parent && parent.item.domain !== args.domain) {
                return {
                  content: [
                    {
                      type: "text",
                      text:
                        `Parent ${partOf} is in domain '${parent.item.domain}', not '${args.domain}'. ` +
                        `A task must sit under a feature in the SAME domain. ` +
                        `Either change the new item's domain to '${parent.item.domain}', pick a feature in '${args.domain}', or omit partOf to land in the '${args.domain}' Inbox.`,
                    },
                  ],
                  isError: true,
                };
              }
            }

            try {
              const input: CreateWorkInput = {
                kind: args.kind as WorkItemKind,
                domain: args.domain,
                title: args.title,
                partOf: partOf || undefined,
                successCriteria: args.successCriteria,
                standing: args.standing,
                assignee: args.assignee || ctx.wolfName,
              };

              const result = await client.create(input);

              let reply = `Created: [${result.item.id}] ${result.item.title}\nKind: ${result.item.kind}\nStage: ${result.item.stage}`;
              if (result.assignedTo) reply += handoffText([{ id: result.item.id as string, from: null, to: result.assignedTo }]);
              reply += overrideNote(args.assignee, result.item.assignee as string | undefined, ctx.wolfName, result.assignedTo);
              // One at a time, reading the binding file inside: parallel creates see each other's binding.
              if (!batch)
                reply += await bindSerial(async () => {
                  const bindInput = { kind: args.kind, assignee: input.assignee, wolf: ctx.wolfName, bound: !!(await readBound(ctx)), bind: args.bind };
                  if (isSubagent()) return ""; // a subagent never binds
                  if ((await resolveBindingRoot(ctx)).readOnly) return `\nNot bound: ${TASK_CONV_NO_BIND}`;
                  if (!shouldBindOnCreate(bindInput)) return `\nNot bound: ${notBoundReason(bindInput)}.`;
                  const refused = await writeBinding(ctx, result.item.id, args.domain, await recordFeatureId(client, result.item));
                  if (refused) return `\nNot bound: ${refused}`;
                  await writeCache(result.item);
                  await syncFeatureStage(client, result.item).catch(() => {});
                  return "\nBound to it.";
                });
              return { content: [{ type: "text", text: reply }] };
            } catch (err) {
              // Queued: the hub mints the id when the create lands, so there is none to report or bind yet.
              if (err instanceof WorkQueuedError)
                return {
                  content: [
                    { type: "text", text: `${err.message} The new item has no ID until then and is not bound; find it with task_query once the hub is back.` },
                  ],
                };
              return failed(err, "Failed to create");
            }
          };

          // Link a new item to its blockers; a failed link is reported, never fatal.
          const linkDeps = async (id: string, deps: string[] | undefined, earlier: Array<string | undefined> | undefined): Promise<string[]> => {
            const out: string[] = [];
            for (const dep of new Set(deps ?? [])) {
              const ref = dep.match(/^\$(\d+)$/);
              let target: string | undefined = dep;
              if (ref) {
                const n = Number(ref[1]);
                const why = !earlier
                  ? "$n refs work only in items"
                  : n >= earlier.length
                    ? "not an earlier item"
                    : !earlier[n]
                      ? "that item failed to create"
                      : "";
                if (why) {
                  out.push(`Error: depends on ${dep} not linked (${why})`);
                  continue;
                }
                target = earlier![n];
              }
              if (!target) continue;
              try {
                await client.link(id, "depends_on", target);
                out.push(`depends on ${target}`);
              } catch (err) {
                out.push(`Error: depends on ${target} not linked: ${err instanceof Error ? err.message : err}`);
              }
            }
            return out;
          };
          if (!args.items) {
            if (!args.kind || !args.domain || !args.title)
              return { content: [{ type: "text", text: "kind, domain and title are required (or pass items)." }], isError: true };
            const res = await createOne(args as One, false);
            const id = (res.content[0].text as string).match(/^Created: \[([^\]]+)\]/)?.[1];
            if (!id || res.isError || !args.dependsOn?.length) return res;
            const extra = await linkDeps(id, args.dependsOn, undefined);
            return { content: [{ type: "text", text: `${res.content[0].text}\n${extra.join("\n")}` }] };
          }
          const ids: Array<string | undefined> = [];
          const lines: string[] = [];
          for (const [i, raw] of args.items.entries()) {
            const ref = raw.partOf?.match(/^\$(\d+)$/);
            const parent = ref ? ids[Number(ref[1])] : raw.partOf;
            if (ref && !parent) {
              ids.push(undefined);
              lines.push(`${i + 1}. Error: partOf ${raw.partOf} was not created`);
              continue;
            }
            const res = await createOne({ ...raw, partOf: parent }, true);
            const text = res.content[0].text as string;
            const made = text.match(/^Created: \[([^\]]+)\] (.*)/);
            const earlier = ids.slice();
            ids.push(made?.[1]);
            let line = made && !res.isError ? `${i + 1}. Created ${made[1]} ${made[2]}` : `${i + 1}. ${res.isError ? "Error: " : ""}${text.split("\n")[0]}`;
            if (made && !res.isError && raw.dependsOn?.length) line += ` (${(await linkDeps(made[1], raw.dependsOn, earlier)).join("; ")})`;
            lines.push(line);
          }
          return { content: [{ type: "text", text: lines.join("\n") }], isError: lines.every((l) => l.includes(". Error: ")) || undefined };
        },
      }),

      // ─── task_note ───────────────────────────────────────────────────────
      defineTypedTool({
        name: "task_note",
        description: "Add a progress note to the active task." + ID_NOTE,
        parameters: Type.Object({
          text: routeField("task_note", "text", "Progress note content"),
          id: Type.Optional(routeField("task_note", "id", "Work item to note (default: the bound one)")),
        }),
        async execute(args: { text: string; id?: string }, ctx: ToolContext): Promise<ToolResult> {
          const binding = await readBound(ctx);
          const target = args.id ?? binding?.taskId;
          if (!target) {
            return {
              content: [{ type: "text", text: "No task bound. Use task_bind first." }],
              isError: true,
            };
          }

          try {
            const noted = await client.note(target, args.text);
            if (noted) await syncFeatureStage(client, noted).catch(() => {});
            return {
              content: [{ type: "text", text: heads(`Note added to ${target}.`, { id: target, title: noted?.title }, boundRef(binding)) }],
            };
          } catch (err) {
            return failed(err);
          }
        },
      }),

      // ─── task_update ─────────────────────────────────────────────────────
      defineTypedTool({
        name: "task_update",
        description: "Update the active work item's working document (plan, notes, findings). Replaces the body of the .md file." + ID_NOTE,
        parameters: Type.Object({
          body: routeField("task_update", "body", "The full updated markdown body (everything below frontmatter)"),
          id: Type.Optional(routeField("task_update", "id", "Work item to update (default: the bound one)")),
        }),
        async execute(args: { body: string; id?: string }, ctx: ToolContext): Promise<ToolResult> {
          const binding = await readBound(ctx);
          const target = args.id ?? binding?.taskId;
          if (!target) {
            return {
              content: [{ type: "text", text: "No task bound. Use task_bind first." }],
              isError: true,
            };
          }

          const found = await findItem(target);
          if (!found) {
            return {
              content: [{ type: "text", text: `Task ${target} not found.` }],
              isError: true,
            };
          }

          try {
            // The Record belongs to memory: whatever the agent writes, the
            // item's current Record section stays as it is.
            const { body: current } = await client.getWithBody(found.item.id);
            const record = extractRecord(current ?? "");
            await client.updateBody(found.item.id, record ? replaceRecordSection(args.body, record) : args.body);
            if (found.item.id === binding?.taskId) await writeCache(found.item);
            return {
              content: [
                {
                  type: "text",
                  text: heads(`Updated working document for: ${found.item.title}`, { id: found.item.id, title: found.item.title }, boundRef(binding)),
                },
              ],
            };
          } catch (err) {
            return failed(err);
          }
        },
      }),

      // ─── task_stage ──────────────────────────────────────────────────────
      defineTypedTool({
        name: "task_stage",
        description:
          "Advance the active task to a new stage. Moving an item to in_build binds it when nothing is bound. Moving to archived does not archive: it files an owner-approval request, approved from the thread card, the Work page or Needs-you." +
          ID_NOTE,
        parameters: Type.Object({
          to: routeField("task_stage", "to", "Target stage: idea, plan, feasibility, approved, in_build, shipped, live, archived"),
          id: Type.Optional(routeField("task_stage", "id", "Work item to move (default: the bound one)")),
        }),
        async execute(args: { to: string; id?: string }, ctx: ToolContext): Promise<ToolResult> {
          let binding = await readBound(ctx);
          const target = args.id ?? binding?.taskId;
          if (!target) {
            return {
              content: [{ type: "text", text: "No task bound. Use task_bind first." }],
              isError: true,
            };
          }

          try {
            if (args.to === "archived") {
              await stageItem(target, args.to);
              const { requestId, existing } = await fileRequest(target, { kind: "archive" });
              return text(queuedText(requestId, existing, target, "archive"));
            }
            const moved = args.to === doneStageName() ? await ship(target) : await stageItem(target, args.to);
            if (isActive(moved.stage)) await syncFeatureStage(client, moved).catch(() => {});
            let reply = `${target} → ${args.to}`;
            if (isActive(moved.stage) && !binding && !isSubagent() && !(await resolveBindingRoot(ctx)).readOnly && isUnit(moved.kind)) {
              const refused = await writeBinding(ctx, moved.id, moved.domain as string, await recordFeatureId(client, moved));
              if (!refused) {
                await writeCache(moved);
                binding = await readBound(ctx);
                reply += "\nNothing was bound, so it is bound now: what you learn goes to its Record.";
              } else {
                reply += `\nNot bound: ${refused}`;
              }
            }
            return {
              content: [{ type: "text", text: heads(reply, { id: target, title: moved.title }, boundRef(binding)) }],
            };
          } catch (err) {
            return failed(err);
          }
        },
      }),

      // ─── task_done ───────────────────────────────────────────────────────
      defineTypedTool({
        name: "task_done",
        raisesCard: true,
        description:
          "Ship the active task and optionally bind to the next unfinished sibling." +
          ID_NOTE +
          " Shipping another item leaves your binding as it is." +
          " To ship SEVERAL tasks, call task_done ONCE with ids: [...] (never one call per task, never parallel calls): the user then answers a single multi-select card, and after their answer you call task_done again with the same ids and confirm: false; only the ones they picked ship, the rest are reported as not shipped.",
        parameters: Type.Object({
          confirm: Type.Optional(Type.Boolean({ description: "Override auto-ship policy" })),
          bindNext: Type.Optional(Type.Boolean({ description: "Auto-bind to next unfinished sibling (default: true)" })),
          id: Type.Optional(routeField("task_done", "id", "Work item to ship (default: the bound one)")),
          ids: Type.Optional(
            Type.Array(Type.String(), {
              description: "Several work items to ship at once, confirmed with ONE multi-select card. Combined with id when both are given.",
            }),
          ),
        }),
        async execute(args: TaskDoneArgs, ctx: ToolContext): Promise<ToolResult> {
          return taskDone(ctx, args);
        },
      }),

      // ─── task_schedule ───────────────────────────────────────────────────
      defineTypedTool({
        name: "task_schedule",
        description:
          "Pin a task to a calendar slot. scheduledFor is 'YYYY-MM-DD HH:MM' " +
          "(local time). durationMinutes keeps the item's stored length when omitted (60 if none). Pass " +
          "scheduledFor='' or clear=true to unschedule. Uses the active task " +
          "if no id provided.",
        parameters: Type.Object({
          scheduledFor: Type.Optional(Type.String({ description: "YYYY-MM-DD HH:MM local time. Empty string unschedules." })),
          durationMinutes: Type.Optional(Type.Number({ description: "Block length in minutes (default: the stored length, else 60)" })),
          clear: Type.Optional(Type.Boolean({ description: "Unschedule the task (clears both fields)" })),
          id: Type.Optional(routeField("task_schedule", "id", "Work item ID (defaults to active task)")),
        }),
        async execute(args: { scheduledFor?: string; durationMinutes?: number; clear?: boolean; id?: string }, ctx: ToolContext): Promise<ToolResult> {
          let targetId = args.id;
          if (!targetId) {
            const binding = await readBound(ctx);
            if (!binding) {
              return {
                content: [{ type: "text", text: "No active task and no id provided." }],
                isError: true,
              };
            }
            targetId = binding.taskId;
          }

          const unscheduling = args.clear === true || args.scheduledFor === "";
          const sched = unscheduling ? null : (args.scheduledFor ?? null);
          if (!unscheduling && !sched) {
            return {
              content: [{ type: "text", text: "Provide scheduledFor='YYYY-MM-DD HH:MM' or clear=true." }],
              isError: true,
            };
          }
          let at: string | null = null;
          if (sched) {
            const conv = scheduledForToAt(sched);
            if ("error" in conv) return { content: [{ type: "text", text: conv.error }], isError: true };
            at = conv.at;
          }

          try {
            // The hub sets 60 when minutes is absent, which would overwrite a stored duration: read it first.
            let minutes = args.durationMinutes;
            if (at !== null && minutes === undefined) minutes = (await client.get(targetId)).durationMinutes ?? 60;
            const item = await client.schedule(targetId, at === null ? null : { at, minutes });
            if (unscheduling) {
              return { content: [{ type: "text", text: `${targetId} unscheduled.` }] };
            }
            const mins = (item as any).durationMinutes ?? args.durationMinutes ?? 60;
            return {
              content: [
                {
                  type: "text",
                  text: `${targetId} scheduled for ${sched} (${mins} min)`,
                },
              ],
            };
          } catch (err) {
            return failed(err);
          }
        },
      }),

      // ─── task_link ───────────────────────────────────────────────────────
      defineTypedTool({
        name: "task_link",
        description:
          "Add dependency links between work items, or remove them with remove:true. Pass rel + target, or several in links. A link's source is its own id, else id, else the active task.",
        parameters: Type.Object({
          rel: Type.Optional(routeField("task_link", "rel", "Relation: depends_on or blocks")),
          target: Type.Optional(routeField("task_link", "target", "Target work item ID")),
          id: Type.Optional(routeField("task_link", "id", "Source work item ID (defaults to active task)")),
          links: Type.Optional(
            Type.Array(
              Type.Object({
                id: Type.Optional(Type.String()),
                rel: Type.String(),
                target: Type.String(),
              }),
              { description: "Several links in one call" },
            ),
          ),
          remove: Type.Optional(Type.Boolean({ description: "Remove the links instead of adding them" })),
        }),
        async execute(
          args: { rel?: string; target?: string; id?: string; links?: Array<{ id?: string; rel: string; target: string }>; remove?: boolean },
          ctx: ToolContext,
        ): Promise<ToolResult> {
          const links = args.links ?? (args.rel && args.target ? [{ rel: args.rel, target: args.target }] : []);
          if (links.length === 0) return { content: [{ type: "text", text: "Pass rel and target, or links." }], isError: true };
          const lines: string[] = [];
          let failures = 0;
          for (const link of links) {
            let sourceId = link.id ?? args.id;
            if (!sourceId) sourceId = (await readBound(ctx))?.taskId;
            if (!sourceId) {
              lines.push("Error: No active task and no id provided.");
              failures++;
              continue;
            }
            try {
              if (args.remove) await client.unlink(sourceId, link.rel, link.target);
              else await client.link(sourceId, link.rel, link.target);
              lines.push(`${args.remove ? "Removed: " : ""}${sourceId} ${link.rel} ${link.target}`);
            } catch (err) {
              failures++;
              lines.push(`Error: ${sourceId} ${link.rel} ${link.target}: ${err instanceof Error ? err.message : err}`);
            }
          }
          return { content: [{ type: "text", text: lines.join("\n") }], isError: failures === links.length || undefined };
        },
      }),

      // ─── task_move ───────────────────────────────────────────────────────
      defineTypedTool({
        name: "task_move",
        description:
          "Move a task under a different parent (default: the bound task). Pass id to move another item: that never binds it or changes your binding, so never bind an item just to move it. Moving the bound task itself does not refresh its cached feature (the memory fold resolves the feature at fold time anyway).",
        parameters: Type.Object({
          to: Type.String({ description: "New parent ID, 'inbox', or 'none'" }),
          id: Type.Optional(routeField("task_move", "id", "Work item to move (default: the bound one)")),
        }),
        async execute(args: { to: string; id?: string }, ctx: ToolContext): Promise<ToolResult> {
          const binding = args.id ? { taskId: args.id } : await readBound(ctx);
          if (!binding) {
            return {
              content: [{ type: "text", text: "No task bound. Use task_bind first." }],
              isError: true,
            };
          }

          try {
            const newParent = args.to === "none" ? null : args.to;
            const moved = await client.moveReport(binding.taskId, newParent);
            return {
              content: [{ type: "text", text: `Moved ${binding.taskId} to ${args.to}${handoffText(moved.reassigned)}` }],
            };
          } catch (err) {
            return failed(err);
          }
        },
      }),

      // ─── task_graduate ───────────────────────────────────────────────────
      defineTypedTool({
        name: "task_graduate",
        raisesCard: true,
        description:
          "Ask the owner to graduate finished work into the knowledge base. You cannot graduate on your own and there is no auto-graduate: the owner decides. " +
          "task_graduate(id) distills one item, previews what would be sent, and files an approval request on the hub (the reply names the request id; report it and move on). " +
          "task_graduate(ids: [...]) offers SEVERAL items in ONE multi-select card (features first, each with a short summary and a more-details link); the owner picks, and their console graduates the picked ones. Your turn ends there. When they answer, call task_graduate once more with the same ids and reconcile: true: it checks each one on the hub and reports which graduated and which did not. Unpicked items stay eligible; offer them again later. named is the list of loose tasks the owner explicitly named; a loose task not in named is not offered (the single id argument counts as named). Features and initiatives need no naming. " +
          "Where no card can be shown (Telegram, headless), ids files one approval request per eligible item instead. " +
          "If it returns an error, no request exists and the owner has not been asked: say so plainly. " +
          "Eligible: a feature whose tasks are all done, an initiative whose features have all graduated, and a loose task only when the owner names it.",
        parameters: Type.Object({
          id: Type.Optional(routeField("task_graduate", "id", "Work item to graduate")),
          ids: Type.Optional(
            Type.Array(Type.String(), { description: "Several work items to offer in ONE multi-select card. Combined with id when both are given." }),
          ),
          named: Type.Optional(
            Type.Array(Type.String(), {
              description:
                "The loose tasks the OWNER explicitly named. A loose task in ids that is not listed here is not offered; the single id argument counts as named. Features and initiatives need no naming.",
            }),
          ),
          reconcile: Type.Optional(
            Type.Boolean({
              description: "With ids, after the owner answered the card: check each item on the hub and report which graduated. Raises no card.",
            }),
          ),
        }),
        async execute(args: { id?: string; ids?: string[]; named?: string[]; reconcile?: boolean }, ctx: ToolContext): Promise<ToolResult> {
          const wanted = [...new Set([...(args.ids ?? []), ...(args.id ? [args.id] : [])].filter((x) => typeof x === "string" && x))];
          if (!wanted.length) return text("Give an id or ids.", true);
          if (!args.ids?.length) {
            const id = wanted[0];
            try {
              const preview = await offerPreview(id, ctx.conversationId);
              const shown = renderGraduationPreview(preview);
              if (preview.blocked) return text(`${shown}\n\nNothing can be requested from this preview. Tell the owner and try again later.`, true);
              const { requestId, existing } = await fileRequest(id, {
                kind: "graduate",
                preview: { contributions: preview.contributions, ...(preview.summary ? { summary: preview.summary } : {}) },
              });
              return text(`${queuedText(requestId, existing, id, `${preview.contributions.length} contributions`)}\n\n${shown}`);
            } catch (err) {
              // Never the outbox "queued" success: only a request the hub holds counts.
              return text(`Graduation request failed, the owner has not been asked: ${err instanceof Error ? err.message : err}`, true);
            }
          }
          return graduateMany(ctx, wanted, new Set([...(args.named ?? []), ...(args.id ? [args.id] : [])]), args.reconcile === true);
        },
      }),
    ],
  });
}

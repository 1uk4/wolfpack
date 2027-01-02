/**
 * WolfEngine: the one typed seam over @earendil-works/pi-durable. No HTTP, no protocol wire concerns; the serving
 * layer composes this with `mapEngineEvents` + `stampEvent`. Nothing outside src/engine/ should import pi-durable
 * going forward (existing harness internals migrate later).
 */
import { dirname } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { Models } from "@earendil-works/pi-ai/models";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  ConversationBusy,
  createRegistry,
  Harness,
  LiveDoc,
  ProviderDoc,
  watchEvents,
  type AgentChange,
  type Conversation,
  type Extension,
  type Submission,
  type TaskId,
  type UserInput,
} from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import {
  compactionSettings,
  contextTokens,
  fixedTokensAfterReset,
  createCompactionHistory,
  startAtRange,
  thresholds,
  type CompactionConfig,
  type EngineContextStats,
} from "./compaction.js";
import { FRESH_START_WORKING, freshStart, memoryFlushes, type FreshStartRequest } from "./fresh-start.js";
import { USER_ENTRY_KIND, cardAnswerEntry, type CardAnswerData } from "./cards.js";
import { attachConversationReader } from "./conversation-reader.js";
import { backupSessionStore, type BackupResult } from "./backup.js";
import type { EngineEvent, EngineSnapshot } from "./events.js";
import { engineVersion } from "./version.js";
import { steerConversation, stopConversation } from "./interrupt.js";
import { CUT_NOTE_KIND, createCutLog, describeCut, STOP_FINAL_KIND, replaceAbortText, type CutKind } from "../tools/interrupt.js";
import { createDrainGate, type DrainGate } from "./drain-gate.js";
import { SubagentOwner, subagentOwnerExtension } from "./owner.js";
import { requestMarkExtension } from "./request-mark.js";
import { reportSummaryCalls } from "./summary-calls.js";
import { anthropicWithAddedModels } from "../providers/anthropic.js";

const ctx = BACKGROUND_CONTEXT;
/** Entry kinds the console never shows (messages.ts keeps only pi.user / pi.assistant): the model-only cut note and the hidden final-step prompt. */
export { CUT_NOTE_KIND, STOP_FINAL_KIND };
function fallbackEntry(line: string, model = "stop-fallback") {
  const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  return {
    kind: "pi.assistant",
    model: [
      {
        role: "assistant",
        content: [{ type: "text", text: line }],
        api: "wolfpack",
        provider: "wolfpack",
        model,
        usage: zero,
        stopReason: "stop",
        timestamp: Date.now(),
      },
    ],
  } as never;
}

export type WhenBusy = "steer" | "followUp" | "reject";
export type ThinkingLevel = NonNullable<AgentChange["thinkingLevel"]>;

/** Thrown by submit() with whenBusy "reject" while a turn is running. Serving maps it to `busy` (409). */
export class EngineBusyError extends Error {
  constructor() {
    super("conversation is busy");
    this.name = "EngineBusyError";
  }
}

export interface WolfEngineOptions {
  /** Default: pi-ai's anthropic provider (api transport; reads ANTHROPIC_API_KEY). */
  models?: Models;
  /** Installed in the registry; conversations select tools from these by name. */
  extensions?: readonly Extension[];
  /** Working directory of conversations that don't set their own. Default: process.cwd(). */
  cwd?: string;
  /** Back up the store before the first open under this engine version. Default true. See backup.ts. */
  backup?: boolean;
  /** Engine fault reports (task faults, session failures). */
  onReport?: (error: unknown) => void;
  /** wolf.yaml `compaction:`. Unset: pi-durable's defaults. See compaction.ts. */
  compaction?: CompactionConfig;
  onSummaryCall?: (conversationId: string | undefined, message: AssistantMessage) => void;
}

export interface ConfigureOptions {
  model?: { provider: string; modelId: string };
  thinkingLevel?: ThinkingLevel | null;
  /** Names of tools (from installed extensions) this conversation may use. */
  tools?: readonly string[];
  cwd?: string;
  /** System-prompt instructions rendered after every extension section. `null` clears. */
  instructions?: string | null;
}

export interface SubmitOptions {
  /** Plain text, or text + image parts (pi-ai content). */
  input: UserInput;
  whenBusy: WhenBusy;
  /**
   * The input answers pending cards: it is placed as a card-answer entry instead of a plain user message (the model
   * still sees `input` as a user message). See cards.ts.
   */
  cardAnswers?: CardAnswerData;
  /** Owner Steer: with whenBusy steer, cut the running tools at once instead of waiting for the tool round. Other steers (handoffs, subagent briefs) keep waiting. */
  interrupt?: boolean;
  /** Deduplication key, saved in the same commit as the submission: a repeat returns the first one and adds nothing. */
  requestId?: string;
}

export interface SubmitResult {
  /** Engine id of the admitted submission (the protocol's messageId). */
  messageId: string;
  disposition: "started" | "steered" | "queued";
}

export interface EngineWatch {
  /** State at attach, captured atomically with the subscription (no gap/dup before the first batch). */
  snapshot: RecentSnapshot;
  /** One array per engine commit. Ends when stop() is called or the engine closes. */
  batches: AsyncIterable<readonly EngineEvent[]>;
  stop(): Promise<void>;
}

const HISTORY_PAGE = 200;

type Entries = EngineSnapshot["entries"];

export type RecentSnapshot = EngineSnapshot & { older?: Entries };

export interface WatchOptions {
  recent?: number;
  keepOlder?: () => (entry: Entries[number]) => boolean;
}

export interface EngineConversation {
  readonly id: string;
  submit(opts: SubmitOptions): Promise<SubmitResult>;
  hasRequest(requestId: string): Promise<boolean>;
  /**
   * Remove a submission that is still queued (pi-durable `Submission.abort`: its inbox item goes and it settles unanswered, so
   * it is never placed, also not after a restart). "taken": already placed into a turn or settled. "unknown": no such submission.
   */
  withdraw(messageId: string): Promise<"withdrawn" | "taken" | "unknown">;
  heldAt?(): number | undefined;
  /** Abort the running turn; resolves when idle. The event stream reports it (turn-end reason aborted). */
  abort(opts?: { stop?: boolean }): Promise<void>;
  configure(opts: ConfigureOptions): Promise<void>;
  /**
   * Manual compaction (reason "manual"; extension beforeCompact hooks run first, inside pi-durable). Works while a turn
   * runs. Resolves once admitted; `done` settles (never rejects) when the compaction task has finished.
   */
  compact(instructions?: string): Promise<{ taskId: string; done: Promise<{ status: "ok" | "failed"; error?: string }> }>;
  /** Context size, window and compaction history. `compacting` covers manual compactions this process started. */
  contextStats(): Promise<EngineContextStats & { compacting: boolean; resets: number }>;
  /** Reset the context to a handoff page, refused (FreshStartRefused) unless idle. See fresh-start.ts. */
  freshStart(request: FreshStartRequest): Promise<void>;
  /** Engine-native events; feed `batches` through mapEngineEvents (seed with `snapshot`). */
  watch(opts?: WatchOptions): Promise<EngineWatch>;
  recentEntries?(upTo: number, count: number): Promise<{ entries: Entries; more: boolean }>;
}

export interface WolfEngine {
  readonly version: string;
  /** Set when open() backed up the store. */
  readonly backup?: BackupResult;
  readonly conversations: {
    /** The store's reserved root conversation, created on first call. `init` applies only at creation. */
    root(init?: ConfigureOptions): Promise<EngineConversation>;
    get(id: string): Promise<EngineConversation | undefined>;
    create(init?: ConfigureOptions): Promise<EngineConversation>;
    /**
     * A conversation owned by a parked task of `ownerId` (a subagent's): memory treats it as task-owned. The task is
     * a background task of the owner, so aborting the owner's turn does not touch it. Returns the owning task's id.
     */
    createOwned(ownerId: string, init?: ConfigureOptions): Promise<{ conversation: EngineConversation; taskId: string }>;
    /** Terminate a subagent's owner task (it is abort-marked and ends `aborted`); the owned conversation's work is aborted with it. */
    releaseOwner(taskId: string): Promise<void>;
    halt(ids: readonly string[], unsent?: (id: string, dropped: readonly string[]) => string | undefined): Promise<void>;
    /** The id the model provider sees as the conversation's stream `sessionId` (undefined until its first request). */
    providerSessionId(id: string): Promise<string | undefined>;
  };
  /**
   * @internal test seam: the opened pi-durable Harness, for tests that must create forks and task-owned
   * conversations (nothing in the serving path does yet). Don't use it elsewhere.
   */
  readonly harness: Harness;
  /** Names of every tool the installed extensions register (what a conversation with no `tools` selection is offered). */
  toolNames(): string[];
  setCompactionStartAt(startAt: number | undefined): void;
  readonly drain: DrainGate;
  /** Continue interrupted work. Call on every start. */
  resume(): Promise<void>;
  close(): Promise<void>;
}

export async function openWolfEngine(storagePath: string, opts: WolfEngineOptions = {}): Promise<WolfEngine> {
  const version = engineVersion();
  const backup = opts.backup === false ? undefined : backupSessionStore(storagePath, { engineVersion: version });

  const models = opts.models ?? defaultModels();
  const registry = createRegistry();
  for (const ext of opts.extensions ?? []) registry.install(ext);
  registry.install(subagentOwnerExtension);
  let written: (tasks: readonly TaskId[]) => void = () => {};
  const drain = createDrainGate({
    settled: (task) => harness.waitForTask(task, ctx),
    onCommit: (listener) => (written = listener),
  });
  registry.install(drain.extension);
  registry.install(requestMarkExtension);
  const cutLog = createCutLog();
  registry.install(cutLog.extension);
  /** Cut calls by call id -> the wording their tool-end shows (stream only; the model reads the note entry). */
  const cutHeads = new Map<string, string>();
  const staleHeads = new Map<string, string[]>();

  /** A cut call's tool-end shows the cut wording instead of pi-durable's generic "was aborted". */
  const cutWording = (e: EngineEvent): EngineEvent => {
    if (e.type !== "tool_execution_end") return e;
    const head = cutHeads.get(e.toolCallId);
    const msg = e.entry?.model?.[0] as { content?: unknown } | undefined;
    if (!head || !msg || !Array.isArray(msg.content)) return e;
    cutHeads.delete(e.toolCallId);
    const content = (msg.content as Array<{ type: string; text?: string }>).map((b) =>
      b.type === "text" && b.text ? { ...b, text: replaceAbortText(b.text, head) } : b,
    );
    return { ...e, entry: { ...e.entry, model: [{ ...msg, content }, ...(e.entry?.model ?? []).slice(1)] } } as EngineEvent;
  };

  interface CutRun {
    note: string | undefined;
  }
  /** Abort the conversation; calls running at that moment are recorded as cut (wording for the stream, one note for the model). */
  const cutRunning = async (conv: Conversation, kind: CutKind): Promise<CutRun> => {
    const calls = cutLog.running(String(conv.id));
    const at = Date.now();
    const heads = calls.map((c) => ({ c, head: describeCut(c.name, c.args, at - c.startedAt, kind) }));
    for (const { c, head } of heads) cutHeads.set(c.id, head);
    await conv.abort(ctx);
    cutLog.forget(String(conv.id)); // idle now: nothing of this conversation is running, whatever its hooks did
    // The stream's tool-end consumes the wording; with nobody watching it would stay, so the conversation's next cut drops what is left (call ids are unique, so a stale head never matches).
    for (const id of staleHeads.get(String(conv.id)) ?? []) cutHeads.delete(id);
    staleHeads.set(
      String(conv.id),
      heads.map(({ c }) => c.id),
    );
    return { note: heads.length ? heads.map((h) => h.head).join("\n") : undefined };
  };
  const writeNote = async (conv: Conversation, note: string | undefined) => {
    if (!note) return;
    await conv.submit({ type: "write", entry: { kind: CUT_NOTE_KIND, model: [{ role: "user", content: note, timestamp: Date.now() }] } }, ctx);
  };

  const storage = await openNodeSqliteStorage(storagePath);
  const defaultCwd = opts.cwd ?? process.cwd();
  let compaction = opts.compaction;
  let compactionNow = compactionSettings(models, compaction);
  const notices: (() => Promise<void>)[] = [];
  const harness: Harness = await Harness.open(
    storage,
    {
      models: opts.onSummaryCall ? reportSummaryCalls(models, () => harness, opts.onSummaryCall, opts.onReport) : models,
      registry,
      env: ({ cwd }) => new NodeExecutionEnv({ cwd: cwd ?? defaultCwd }),
      onReport: opts.onReport,
      settings: () => (compactionNow ? { compaction: compactionNow } : {}),
    },
    ctx,
  );

  harness.subscribeCommits((commit) => written(commit.changes.flatMap((c) => (c.type === "task" ? [c.value.id] : []))));

  const detachReader = attachConversationReader(harness, dirname(storagePath));

  const toolsByName = (names: readonly string[]) => {
    const all = registry.snapshot().tools();
    return names.map((n) => {
      const hit = all.find((t) => t.tool.name === n);
      if (!hit) throw new Error(`unknown tool: ${n}`);
      return hit.tool;
    });
  };

  const agentChange = (c: ConfigureOptions = {}) => ({
    ...(c.model ? { model: c.model } : {}),
    ...(c.thinkingLevel !== undefined ? { thinkingLevel: c.thinkingLevel } : {}),
    ...(c.tools ? { tools: toolsByName(c.tools) } : {}),
    ...(c.cwd ? { cwd: c.cwd } : {}),
    ...(c.instructions !== undefined ? { instructions: c.instructions } : {}),
  });

  const manual = new Map<string, { taskId: string; done: Promise<{ status: "ok" | "failed"; error?: string }> }>();
  const compactionHistory = createCompactionHistory();
  const flushes = memoryFlushes(opts.extensions ?? []);

  async function* entryPages(conv: Conversation, upTo: number, order: "ascending" | "descending") {
    let cursor: Parameters<Conversation["entries"]>[2];
    do {
      const page = await conv.entries({ maxEntryId: upTo as Entries[number]["id"], order }, HISTORY_PAGE, cursor, ctx);
      cursor = page.next;
      yield page;
      await new Promise<void>((r) => setImmediate(r));
    } while (cursor !== undefined);
  }

  const readRecent = async (conv: Conversation, upTo: number, count: number, reach = upTo): Promise<{ entries: Entries; more: boolean }> => {
    const out: Array<Entries[number]> = [];
    for await (const { items, next } of entryPages(conv, upTo, "descending")) {
      for (const [i, e] of items.entries()) {
        out.push(e);
        if (out.length >= count && e.id <= reach && e.kind === USER_ENTRY_KIND)
          return { entries: out.reverse(), more: i < items.length - 1 || next !== undefined };
      }
    }
    return { entries: out.reverse(), more: false };
  };

  const recentSnapshot = async (conv: Conversation, snap: EngineSnapshot, o: WatchOptions): Promise<RecentSnapshot> => {
    if (o.recent === undefined || snap.entries.length === 0) return snap;
    const ids = snap.entries.filter((e) => e.head === undefined).map((e) => e.id);
    const newest = Math.max(...snap.entries.map((e) => e.id));
    const { entries, more } = await readRecent(conv, newest, o.recent, ids.length ? Math.min(...ids) : newest);
    if (!more) return { ...snap, entries };
    const older: Array<Entries[number]> = [];
    const keep = o.keepOlder?.();
    for await (const { items } of entryPages(conv, entries[0]!.id - 1, "ascending")) if (keep) older.push(...items.filter(keep));
    return { ...snap, entries, older };
  };

  const wrap = (conv: Conversation): EngineConversation => {
    /** The running Stop final step: the owner's next message cancels it and gets the tools back before anything is submitted. */
    interface StopFinal {
      cancelled: boolean;
      sub?: Submission;
      /** The tools-off change (and the read of the tools it replaces): restore waits for it, so tools never end up off. */
      configured: Promise<unknown>;
      restore(): Promise<void>;
    }
    let stopFinal: StopFinal | undefined;
    const endStopFinal = async (): Promise<void> => {
      const s = stopFinal;
      stopFinal = undefined;
      if (!s) return;
      s.cancelled = true;
      await s.restore();
    };
    /** Owner steers of this conversation run one after another, so none sees "busy" or is lost. */
    let steerChain: Promise<unknown> = Promise.resolve();
    return {
      id: String(conv.id),
      heldAt: () => drain.heldAt(String(conv.id)),

      async compact(instructions) {
        const id = String(conv.id);
        const running = manual.get(id);
        if (running) return running;
        const taskId = await conv.compact(instructions, ctx);
        const done = harness
          .waitForTask(taskId, ctx)
          .then(
            (): { status: "ok" | "failed"; error?: string } => ({ status: "ok" }),
            (e): { status: "ok" | "failed"; error?: string } => ({ status: "failed", error: e instanceof Error ? e.message : String(e) }),
          )
          .then((r) => {
            manual.delete(id);
            return r;
          });
        const entry = { taskId: String(taskId), done };
        manual.set(id, entry);
        return entry;
      },

      async freshStart(request) {
        const blocked = (toolResult?: number) => (stopFinal ? FRESH_START_WORKING : request.blocked(toolResult));
        await freshStart(harness, conv.id, flushes, { ...request, blocked });
      },

      async contextStats() {
        const id = String(conv.id);
        const view = await conv.context(ctx);
        let window: number | undefined;
        const ref = (await conv.agent(ctx)).model;
        if (ref) window = models.getModel(ref.provider, ref.modelId)?.contextWindow;
        // Live document, not a watch (which builds a snapshot); read before the history, so a compaction finishing between the two is counted.
        let compacting = manual.has(id);
        compacting ||= ((await harness.snapshot(LiveDoc, conv.id, ctx))?.compactions?.length ?? 0) > 0;
        const hist = await compactionHistory(conv);
        return {
          tokens: contextTokens(view) + (await fixedTokensAfterReset(conv, view)),
          ...(window ? { window, ...thresholds(window, compaction), ...startAtRange(window, compaction) } : {}),
          compactions: { count: hist.count, ...(hist.lastAt !== undefined ? { lastAt: hist.lastAt } : {}) },
          resets: hist.resets,
          compacting,
        };
      },

      async hasRequest(requestId) {
        return (await harness.commit((tx) => tx.submissionByRequest(conv.id, requestId), ctx)) !== undefined;
      },

      async submit({ input, whenBusy, cardAnswers, interrupt, requestId }) {
        const inStopFinal = stopFinal !== undefined;
        await endStopFinal(); // tools back on before any owner input starts a turn
        const send = async (busy: WhenBusy) => {
          let sub;
          try {
            const extra = { ...(cardAnswers ? { entry: cardAnswerEntry(cardAnswers) } : {}), ...(requestId !== undefined ? { requestId } : {}) };
            sub = await conv.submit({ type: "input", content: input, whenBusy: busy, ...extra }, ctx);
          } catch (err) {
            if (err instanceof ConversationBusy) throw new EngineBusyError();
            throw err;
          }
          const status = (await sub.status(ctx)).status;
          const disposition = status === "queued" ? (busy === "steer" ? "steered" : "queued") : "started";
          return { messageId: String(sub.id), disposition } as const;
        };
        // Interrupt only when it cuts a running tool (or the Stop final step): a model step in flight is not thrown away, the steer is placed at the next boundary.
        if (whenBusy !== "steer" || !interrupt || (!inStopFinal && cutLog.running(String(conv.id)).length === 0)) return send(whenBusy);
        // Steer interrupts at once: cut the running tools, then deliver as the next turn's input (the abort withdraws queued inputs, so after it).
        let cut: CutRun = { note: undefined };
        const run = steerChain.then(() =>
          steerConversation({
            tryStart: () => send("reject").catch((e) => (e instanceof EngineBusyError ? ("busy" as const) : Promise.reject(e))),
            abort: async () => void (cut = await cutRunning(conv, "steer")),
            note: () => writeNote(conv, cut.note),
            deliver: () => send("reject"),
            log: (m) => console.warn(m),
          }),
        );
        steerChain = run.catch(() => {});
        return run;
      },

      async withdraw(messageId) {
        const r = await harness.abortSubmission(Number(messageId) as never, ctx, conv.id);
        // Every other abortSubmission result (already started, steered in, completed, aborted) means it is no longer queued: taken.
        return r === "aborted" ? "withdrawn" : r === "not_found" ? "unknown" : "taken";
      },

      async abort(o) {
        if (!o?.stop) return conv.abort(ctx);
        // Owner Stop: when it cuts a running tool, follow with one short no-tools reply; otherwise a plain abort.
        let cut: CutRun = { note: undefined };
        // Resolves once the tools are dead and noted; the short reply then runs on its own (nobody waits on the model).
        let mine: StopFinal | undefined;
        await stopConversation({
          abort: async () => void (cut = await cutRunning(conv, "stop")),
          note: () => writeNote(conv, cut.note),
          finalStep: async (instruction, token) => {
            if (!cut.note) return; // nothing was cut: no reply to add
            // Registered before the first await: an owner submit arriving at any point from here on cancels the step and restores the tools after the tools-off change.
            let prior: readonly unknown[] = [];
            const state: StopFinal = {
              cancelled: false,
              configured: Promise.resolve(),
              restore: async () => {
                await state.configured.catch(() => {});
                await conv.configure({ tools: prior.map((t) => (t as { tool?: unknown }).tool ?? t) } as never, ctx);
              },
            };
            state.configured = (async () => {
              prior = (await conv.agent(ctx)).tools;
              await conv.configure({ tools: [] } as never, ctx); // tools off for this one step, restored after whatever happens
            })();
            mine = state;
            stopFinal = state;
            try {
              await state.configured;
              if (state.cancelled || token.cancelled) return; // an owner message or the timeout got here first: submit nothing
              state.sub = await conv.submit({ type: "input", content: instruction, whenBusy: "reject", entry: { kind: STOP_FINAL_KIND } }, ctx);
              await state.sub.wait(ctx);
            } finally {
              if (stopFinal === state) stopFinal = undefined;
              await state.restore();
            }
          },
          fallback: async (line) => {
            // Only while the final step's own submission is the one running: otherwise a newer owner turn is active and stays untouched.
            const sub = mine?.sub;
            if (!mine || !sub || (await sub.status(ctx)).status !== "placed") return;
            await conv.abort(ctx);
            await conv.submit({ type: "write", entry: fallbackEntry(line) }, ctx);
          },
          log: (m) => console.warn(m),
        });
      },

      async configure(c) {
        await conv.configure(agentChange(c), ctx);
      },

      recentEntries: (upTo, count) => readRecent(conv, upTo, count),

      async watch(o = {}) {
        const stream = await watchEvents(harness, conv.id, ctx);
        const queue: (readonly EngineEvent[])[] = [];
        let wake: (() => void) | undefined;
        let done = false;
        stream.closed.then(() => {
          done = true;
          wake?.();
        });
        stream.start(async (events) => {
          queue.push(events.map(cutWording));
          wake?.();
        });
        const resynced = (e: Parameters<typeof recentSnapshot>[1]) =>
          recentSnapshot(conv, e, o).catch((err) => {
            opts.onReport?.(err);
            return e;
          });
        async function* batches() {
          while (true) {
            const next = queue.shift();
            if (next) yield await Promise.all(next.map((e) => (e.type === "snapshot" ? resynced(e) : e)));
            else if (done) return;
            else await new Promise<void>((r) => (wake = r));
          }
        }
        return {
          snapshot: await recentSnapshot(conv, stream.snapshot, o),
          batches: batches(),
          stop: async () => {
            await stream.stop();
          },
        };
      },
    };
  };

  return {
    version,
    backup,
    conversations: {
      async root(init) {
        const conv = await harness.root(ctx, { agent: agentChange(init) });
        return wrap(conv);
      },
      async get(id) {
        const conv = await harness.conversation(Number(id) as never, ctx);
        return conv ? wrap(conv) : undefined;
      },
      async create(init) {
        return wrap(await harness.createConversation({ ownership: { kind: "ownerless" }, agent: agentChange(init) }, ctx));
      },
      async createOwned(ownerId, init) {
        const taskId = await harness.commit(
          (tx) => tx.createTask(SubagentOwner, {}, { ownership: { kind: "conversation" }, conversationId: Number(ownerId) as never, background: true }),
          ctx,
        );
        let conv: Conversation;
        try {
          conv = await harness.createConversation({ ownership: { kind: "task", taskId }, agent: agentChange(init) }, ctx);
        } catch (e) {
          await harness.abortTask(taskId, ctx).catch(() => {});
          throw e;
        }
        return { conversation: wrap(conv), taskId: String(taskId) };
      },
      async releaseOwner(taskId) {
        await harness.abortTask(Number(taskId) as never, ctx);
      },
      async halt(ids, unsent) {
        if (!ids.length) return;
        const { tasks, submissions } = await harness.inspect(ctx);
        for (const id of ids) {
          const conversationId = Number(id) as never;
          const dropped: string[] = [];
          for (const s of submissions) {
            if (s.conversationId !== conversationId || s.status !== "queued") continue;
            await harness.abortSubmission(s.id, ctx, conversationId);
            dropped.push(String(s.id));
          }
          for (const { record } of tasks) if (record.conversationId === conversationId) await harness.abortTask(record.id, ctx);
          const line = unsent?.(id, dropped);
          if (!line) continue;
          const halted = tasks.filter(({ record }) => record.conversationId === conversationId).map(({ record }) => record.id);
          notices.push(async () => {
            await Promise.all(halted.map((task) => harness.waitForTask(task, ctx)));
            const conv = await harness.conversation(conversationId, ctx);
            await conv?.submit({ type: "write", entry: fallbackEntry(line, "notice") }, ctx);
          });
        }
      },
      async providerSessionId(id) {
        return (await harness.snapshot(ProviderDoc, Number(id) as never, ctx))?.sessionId;
      },
    },
    harness,
    drain,
    toolNames: () =>
      registry
        .snapshot()
        .tools()
        .map((t) => t.tool.name),
    setCompactionStartAt(startAt) {
      const { startAt: _old, ...rest } = compaction ?? {};
      compaction = { ...rest, ...(startAt !== undefined ? { startAt } : {}) };
      compactionNow = compactionSettings(models, compaction);
    },
    resume: async () => {
      harness.resume();
      await Promise.all(notices.splice(0).map((say) => say()));
    },
    close: async () => {
      detachReader();
      await harness.close(ctx);
    },
  };
}

function defaultModels(): Models {
  const models = createModels();
  models.setProvider(anthropicWithAddedModels());
  return models;
}

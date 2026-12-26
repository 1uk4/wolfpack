/**
 * ThreadRuntime: everything wolfd holds for ONE thread: its engine conversation, the single watcher on it, the pump
 * that maps engine batches to protocol events, the running slot, the per-turn replay buffer, SSE subscribers, the
 * message list, the card tracker and the derived status. A WolfServer owns one per thread (home, feature threads) and
 * routes look the thread up; nothing here is shared between threads, so turns on different threads run concurrently
 * and `busy` is per thread. Wolf-wide concerns (the activity stream, memory routes, listeners) stay in the server and
 * reach it through `ThreadHost`.
 */
import type { FocusStore } from "../ports/focus-store.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  pageRange,
  type Actor,
  type AttachmentRef,
  type Card,
  type CardAnswers,
  type InFlightPartial,
  type PendingCard,
  type SubmitAck,
  DEFAULT_THREAD_SETTINGS,
  resolveThreadSettings,
  type ThreadSettings,
  type ThreadTier,
  type ThreadContext,
  type ThreadDetail,
  type ThreadEvent,
  type ThreadMessage,
  type ThreadStatus,
  type AnyThreadSummary,
  type WolfEvent,
} from "@wolfpack/protocol";
import {
  EngineBusyError,
  createEventMapper,
  stampEvent,
  type EngineConversation,
  type EngineEvent,
  type EngineSnapshot,
  type EngineWatch,
  type EventMapper,
  type MappedEvent,
  type SubmitOptions,
  type ThreadEventDraft,
} from "@wolfpack/engine/turn";
import { applyEntry, messagesFromEntries } from "./messages.js";
import { invokedSkills } from "../context/skill-command.js";
import { escapeSkillHeaders } from "@wolfpack/engine/notices/skill-block.js";
import { OwnerCutFlag, ownerSteer } from "./thread-interrupt.js";
import { textOf } from "./thread-text.js";
import { AttachmentError, attachmentsInText, inlineAttachments, recordSubmissionQuietly } from "./attachments.js";
import { fetchNotice, withTaskNotice, type PendingNotice } from "./task-notice.js";
import {
  ATTACHMENT_MAX_PER_SUBMIT,
  type LedgerEntry,
  type LedgerKind,
  type LedgerParty,
  type CardNoteBody,
  type SaveCardPageBody,
  type SubmitCardBody,
} from "@wolfpack/protocol";
import { excludeFromFreeze, forgetContext } from "@wolfpack/engine/notices/context-notice.js";
import { CardTracker, survivesMessage, sourceOf, type ReadyAnswer, supersededNotes } from "../cards/cards.js";
import { cardAnswersOf, ThreadCardOps, type AnswerState } from "../cards/thread-cards.js";
import { HeldQueue } from "./held-queue.js";
import type { HeldOrigin } from "./held-store.js";
import { ThreadCompaction } from "./thread-compaction.js";
import { ThreadReplay } from "./thread-replay.js";
import { HttpError } from "../http-error.js";
import { memory } from "../adapters/memory.js";
import { cardQuestionText } from "../children/child-text.js";
import type { ThreadChild } from "./thread-child.js";
const { runInTurnContext } = memory();

import { assertChatOn, type ThreadHost, type WolfEventDraft } from "./thread-host.js";
export type { ThreadHost, WolfEventDraft };
/**
 * Default silence (ms) before a running turn counts as stalled. Deliberately above the bridge's own 90 s idle timeout:
 * the bridge kills a silent round (including a long non-streamed fallback) at 90 s and pi-durable retries it, so this
 * watchdog only needs to fire when the bridge itself is wedged. The retry's events (model-error record, new
 * generation / run start) are engine events and count as activity, so an error + retry at ~90 s does not trip it.
 */
const DEFAULT_STALL_TIMEOUT_MS = 120_000;
/** A tool call in flight this long (ms) is reported to the console and the log; then again at most this often per call. */
const LONG_TOOL_MS = 5 * 60_000;
/** Start of the error message the stall watchdog emits before it aborts a turn; the subagent manager matches on it. */
export const STALL_ERROR_PREFIX = "Turn stalled";

const OPERATOR: Actor = { id: "operator", kind: "operator" };
const SYSTEM: Actor = { id: "wolfd", kind: "system" };

/** An owner submission the engine accepted as queued: a chat message (text, refs) or a card answer (cardAnswers). */
interface QueuedOwner {
  text: string;
  typed?: readonly string[];
  refs: readonly AttachmentRef[];
  /** Who sent it: a re-send keeps it. Unset for card answers. */
  origin?: SubmitOrigin;
  cardAnswers?: ReadyAnswer[];
  /** The engine id the owner (and the console row) knows this message by; kept across an abort's resubmission. */
  origId?: number;
}

/** Tools whose args are kept from start to end for the host's toolEnded hook (the graph hand-off and review events, and kb_search hits). */
const TOOL_END_TOOLS = new Set(["thread_open", "thread_review", "kb_search"]);

/** Who sent a message: see Thread.submit. */
type SubmitOrigin = "owner" | "agent" | "system";
export interface SubmitOpts {
  origin: SubmitOrigin;
  internal?: boolean;
  resubmit?: boolean;
  viaManager?: boolean;
  /** What the owner typed, per message, where `text` holds more than that (folder notice, merged re-send, a child's waiting messages): /<skill> is judged on it. Default: `[text]` for "owner", else none. */
  typed?: readonly string[];
}

export class ThreadRuntime {
  readonly cards: CardTracker;
  private readonly replay: ThreadReplay;
  private readonly compaction: ThreadCompaction;
  private running: { turnId: string; startedAt: string } | null = null;
  private turnStarts = 0;
  private messages: ThreadMessage[] = [];
  private queuedInputs = new Set<number>();
  /** Owner steers/follow-ups the engine accepted as queued (submission id -> what was sent), until placed or withdrawn. */
  private readonly ownerQueued = new Map<number, QueuedOwner>();
  /** Submission ids the engine has placed (or finished): a submit that returns late must not track these. */
  private readonly settledIds = new Map<number, { status: string; reason?: string }>();
  private readonly cutFlag = new OwnerCutFlag();
  ownerInterrupting = (): boolean => this.cutFlag.on;
  /** Owner messages withdrawn by an abort, waiting to be re-submitted as the next turn (original order). */
  private withdrawn: Array<QueuedOwner & { tries?: number }> = [];
  /** Original submission id -> the engine id its abort-resend got (single-message resends only), so a late × still finds it. */
  private readonly resentAs = new Map<number, { id: number; merged: boolean }>();
  /** The abort-resend being sent right now (from taking the batch until the engine acked or failed): a × in that window edits or waits for it. */
  private inflight: { items: Array<QueuedOwner & { tries?: number }>; started: boolean; done: Promise<void> } | null = null;
  /** Withdraw attempts the engine has not answered yet, per id: their settle event must not trigger a resend. */
  private readonly withdrawing = new Map<number, number>();
  /** Submission ids the owner withdrew (the × on a queued row): the engine settles them "aborted" too, but they are not resent. Bounded. */
  private readonly ownerWithdrawn = new Set<number>();
  private resubmitting = false;
  private lastActivity = Date.now();
  private toolsInFlight = new Set<string>();
  /** Start time and name of each tool call in flight, for the long-tool report (work-wolfpack-mtoN31X). */
  private toolStarts = new Map<string, { name: string; at: number }>();
  private longToolReported = new Map<string, number>();
  /** Args of top-level tools in flight, by call id, for the end observer. */
  private toolArgs = new Map<string, unknown>();
  private stallTimer?: ReturnType<typeof setTimeout>;
  private seenEntries = new Set<EngineSnapshot["entries"][number]["id"]>();
  private readonly waiters = new Set<() => void>();
  /** Answers being submitted (see AnswerState); shared with the card side. */
  private readonly answer: AnswerState = { count: 0, startedAt: null };
  /** > 0 while a batch is being applied: thread-status is announced when it ends. */
  private holdStatus = 0;
  private lastStatus: ThreadStatus = "idle";
  private readonly cardOps: ThreadCardOps;
  private attached = false;
  private watch?: EngineWatch;
  private mapper?: EventMapper;
  private pump?: Promise<void>;
  /** The engine already had history when this thread was attached (a restart): the thread existed before. */
  hadHistory = false;

  /** Composer settings. A tier change made while a turn runs waits in `pendingTier` and is applied when the turn ends. */
  settings: ThreadSettings;
  private pendingTier?: ThreadTier;

  /** Called for every event this thread emits (a subagent's manager watches its child's turns through it). */
  private readonly observers = new Set<(ev: ThreadEvent) => void>();

  constructor(
    /** Replaced by the owner of a subagent thread as the child's state, step and tokens change. */
    public summary: AnyThreadSummary,
    readonly conv: EngineConversation,
    private readonly host: ThreadHost,
  ) {
    this.replay = new ThreadReplay({ threadId: summary.id, running: () => this.running, detail: () => this.detail(), closed: () => !!this.summary.closed });
    this.compaction = new ThreadCompaction(conv, summary.id, (compacting) => this.emit({ type: "context-changed", compacting }));
    this.cards = new CardTracker(summary.id, (card) => sourceOf(card, this.summary));
    this.held = new HeldQueue({
      den: host.den,
      threadId: summary.id,
      pendingCards: () => this.cards.pending().length,
      deliver: (h) =>
        this.deliver(h.text, h.whenBusy, h.refs, {
          origin: h.origin,
          ...(h.typed ? { typed: h.typed } : {}),
          ...(h.internal ? { internal: true } : {}),
          ...(h.viaManager ? { viaManager: true } : {}),
        }),
      onError: (e) => host.onError(e),
    });
    this.cardOps = new ThreadCardOps({
      id: summary.id,
      host,
      tracker: this.cards,
      answer: this.answer,
      running: () => this.running,
      turnStarts: () => this.turnStarts,
      submitTurn: (req) => this.submitTurn(req),
      trackQueued: (r, item) => this.trackQueued(r, item),
      waitFor: (pred, label) => this.waitFor(pred, label),
      emit: (d) => this.emit(d),
      notify: () => this.notify(),
      syncStatus: () => this.syncStatus(),
      relayToAncestors: (d) => this.relayToAncestors(d),
      refreshAncestorStatus: () => this.refreshAncestorStatus(),
    });
    this.settings = summary.settings ? resolveThreadSettings(summary.settings) : { ...DEFAULT_THREAD_SETTINGS };
    // A subagent child is short-lived: its prompt sections are not frozen and it gets no context notices.
    if (summary.kind === "subagent" && host.den) excludeFromFreeze(host.den, conv.id);
  }

  /**
   * Adopt new settings. The tier is applied to the conversation now when no turn is running (or being resumed by an
   * answer); otherwise from the next turn on: the running turn finishes on the model it started with. Throws when the
   * engine refuses the configure (the settings stay as they were).
   */
  async applySettings(next: ThreadSettings): Promise<void> {
    if (next.tier !== this.settings.tier) {
      if (this.running || this.answer.count > 0) this.pendingTier = next.tier;
      else {
        await this.configureNow(next.tier);
        this.pendingTier = undefined;
      }
    }
    this.settings = next;
  }

  /** Re-apply the thread's model (after a model PUT): now when idle, else from the next turn; a running turn is not interrupted. */
  async refreshModel(): Promise<void> {
    if (this.running || this.answer.count > 0) this.pendingTier = this.settings.tier;
    else await this.configureNow(this.settings.tier);
  }

  /** An idle configure in flight: submit() waits for it so a turn never starts on the old model. */
  private configuring?: Promise<void>;
  private async configureNow(tier: ThreadTier): Promise<void> {
    const p = this.host.applyTier?.(this.conv, tier) ?? Promise.resolve();
    const settled = p
      .then(
        () => {},
        () => {},
      )
      .then(() => {
        if (this.configuring === settled) this.configuring = undefined;
      });
    this.configuring = settled;
    await p;
  }

  private flushPendingTier(): void {
    const tier = this.pendingTier;
    if (!tier) return;
    this.pendingTier = undefined;
    this.host.applyTier?.(this.conv, tier)?.catch((e) => this.host.onError(e));
  }

  /** Attach the single watcher and start pumping. */
  async attach(): Promise<void> {
    const w = await this.conv.watch();
    this.watch = w;
    this.rebase(w.snapshot, true);
    // The initial snapshot does not pass through the pump's snapshot branch: pick up a compaction already running.
    this.compaction.setAuto(w.snapshot.compactions.length > 0);
    this.attached = true;
    this.held.load();
    this.lastStatus = this.status();
    this.hadHistory = w.snapshot.entries.length > 0;
    this.mapper = createEventMapper(w.snapshot);
    this.pump = this.runPump(w);
    if (this.held.length > 0) this.held.drain(); // held before a restart: delivered once no card is pending
  }

  async close(): Promise<void> {
    this.held.close(); // held messages stay on disk (replayed when the thread loads again)
    this.disarmWatchdog();
    this.replay.close(); // release held thread streams (their sockets, keepalives and subscribers)
    await this.watch?.stop().catch(() => {});
    await this.pump?.catch(() => {});
    // No compaction is tracked past close; tell a consumer still on the stream that it ended.
    this.compaction.reset();
    // The conversation is gone (deleted, closed or shutting down): free its frozen-section memory.
    if (this.host.den) forgetContext(this.host.den, this.conv.id);
  }

  contextStats = (): Promise<ThreadContext> => this.compaction.contextStats();

  compact(instructions: string | undefined, onDone: (r: { status: "ok" | "failed"; error?: string }) => void): Promise<void> {
    return this.compaction.compact(instructions, onDone);
  }

  /** Abort the running turn and wait until the pump has seen it end (bounded by settleMs, which warns). */
  async abort(opts: { fromOwner?: boolean } = {}): Promise<void> {
    if (opts.fromOwner && this.isChild && this.host.childOwner) return this.host.childOwner.abort(this.summary.id);
    const was = this.running !== null;
    await this.conv.abort(opts.fromOwner ? { stop: true } : undefined); // owner Stop: also the short "stopped while…" reply
    if (was) await this.waitFor(() => this.running === null, "the running turn to end");
  }

  /** A steer or follow-up the engine accepted but has not started yet: another run follows the one that is ending. */
  get hasQueuedInput(): boolean {
    return this.queuedInputs.size > 0;
  }

  /** Messages the engine accepted at the submit entry and no turn has taken yet (a count only). */
  get waitingCount(): number {
    return this.queuedInputs.size;
  }

  get isRunning(): boolean {
    return this.running !== null;
  }

  private readonly held: HeldQueue; // non-owner messages waiting behind an open card
  /** Watch this thread's events (synchronously, in emit order). Returns the unsubscribe. */
  observe(fn: (ev: ThreadEvent) => void): () => void {
    this.observers.add(fn);
    return () => this.observers.delete(fn);
  }

  /** How many messages the thread holds (a resume's submit adds one: recover() compares before and after). */
  messageCount(): number {
    return this.messages.length;
  }

  /** Whether a user message contains `needle` (a steer's delivery id: the parent already took it). */
  hasUserText(needle: string): boolean {
    return this.messages.some((m) => m.role === "user" && m.text.includes(needle));
  }

  /** The text of the newest assistant message (a subagent's final answer once its turn ended), or "". */
  lastAssistantText(): string {
    for (let i = this.messages.length - 1; i >= 0; i--) if (this.messages[i].role === "assistant" && this.messages[i].text.trim()) return this.messages[i].text;
    return "";
  }

  // ------------------------------------------------------------- pump

  private async runPump(w: EngineWatch): Promise<void> {
    try {
      for await (const batch of w.batches) this.applyBatch(batch);
      this.applyMapped(this.mapper!.flush());
    } catch (e) {
      if (!this.host.closing()) this.host.onError(e);
    }
  }

  private applyBatch(batch: readonly EngineEvent[]): void {
    // Status is announced once, after the whole batch is mapped: a dismissal and the turn-start it precedes must not
    // surface as needs-you -> idle -> busy.
    this.holdStatus++;
    try {
      this.applyBatchInner(batch);
    } finally {
      this.holdStatus--;
      this.syncStatus();
    }
  }

  private applyBatchInner(batch: readonly EngineEvent[]): void {
    // Activity = anything from the model, a tool or the run (incl. a retry's error record / new generation). Queued
    // submission records and snapshots are not: an owner typing into a hung turn must not keep it alive.
    if (batch.some((e) => e.type !== "snapshot" && !(e.type === "submission" && (e as { record?: { status?: string } }).record?.status === "queued")))
      this.lastActivity = Date.now();
    for (const ev of batch) {
      if (ev.type === "tool_execution_start") {
        this.toolsInFlight.add(String((ev as { toolCallId?: unknown }).toolCallId));
        this.toolStarts.set(String((ev as { toolCallId?: unknown }).toolCallId), { name: String((ev as { toolName?: unknown }).toolName), at: Date.now() });
        try {
          const s = ev as { toolName?: string; args?: unknown; parentToolCallId?: string };
          if (!s.parentToolCallId) {
            this.host.toolStarted?.(this.summary.id, String(s.toolName), s.args);
            if (this.host.toolEnded && TOOL_END_TOOLS.has(String(s.toolName))) this.toolArgs.set(String((ev as { toolCallId?: unknown }).toolCallId), s.args);
          }
        } catch {
          /* observer only */
        }
      } else if (ev.type === "tool_execution_end") {
        const callId = String((ev as { toolCallId?: unknown }).toolCallId);
        this.toolsInFlight.delete(callId);
        this.toolStarts.delete(callId);
        this.longToolReported.delete(callId);
        if (this.toolArgs.has(callId)) {
          const args = this.toolArgs.get(callId);
          this.toolArgs.delete(callId);
          try {
            const m = (ev as { entry?: { model?: Array<{ content?: unknown; isError?: boolean } | undefined> } }).entry?.model?.[0];
            const text = Array.isArray(m?.content)
              ? (m!.content as { type?: string; text?: string }[])
                  .filter((c) => c?.type === "text")
                  .map((c) => c.text ?? "")
                  .join("")
              : "";
            this.host.toolEnded?.(this.summary.id, String((ev as { toolName?: unknown }).toolName), args, text, m?.isError === true);
          } catch {
            /* observer only */
          }
        }
      }
      if (ev.type === "snapshot") {
        this.resetMessages(ev.entries);
        this.compaction.setAuto(ev.compactions.length > 0);
      } else if (
        (ev.type === "message_end" || ev.type === "tool_execution_end" || (ev as { entry?: { kind?: string } }).entry?.kind === "pi.compaction") &&
        (ev as Extract<typeof ev, { type: "message_end" }>).entry &&
        !this.seenEntries.has((ev as Extract<typeof ev, { type: "message_end" }>).entry.id)
      ) {
        // (a compaction entry may arrive on any entry-carrying event; it is applied once, like a message)
        const entry = (ev as Extract<typeof ev, { type: "message_end" }>).entry;
        this.seenEntries.add(entry.id);
        const before = this.messages.length;
        applyEntry(this.messages, entry);
        const stored = this.messages.length > before ? this.messages[this.messages.length - 1] : undefined;
        if (stored && stored.role === "user") this.emit({ type: "message", message: { ...stored } });
        // A dismissal (a skip, or a plain submit superseding cards) changes thread status: wake waiters.
        const closed = this.cards.apply(entry);
        this.cardOps.syncCards(closed);
        const changedIds = this.cards.takeChanged();
        for (const id of changedIds) this.cardOps.announceHeld(id);
        for (const why of this.cards.takeLateRevise()) {
          this.submit(`Note: your earlier ask_revise was NOT applied: ${why}`, "followUp", [], { origin: "system", internal: true }).catch((e) =>
            this.host.onError(e),
          );
        }
        if (changedIds.length || [...closed.values()].some((c) => c !== "answered")) this.notify();
      }
    }
    this.applyMapped(this.mapper!.push(batch));
    // After the mapped events: a turn-end in this batch is seen while the input that follows it still counts as queued.
    for (const ev of batch) {
      if (ev.type !== "submission" || ev.record.type !== "input") continue;
      if (ev.record.status === "queued") this.queuedInputs.add(Number(ev.record.id));
      else this.queuedInputs.delete(Number(ev.record.id));
      this.trackOwnerRecord(ev.record as { id: unknown; status: string; reason?: string });
    }
    this.maybeResubmit();
  }

  /** Keep owner messages: a queued one that the engine withdraws (abort) is remembered, a placed one is forgotten. */
  private trackOwnerRecord(r: { id: unknown; status: string; reason?: string }): void {
    const id = Number(r.id);
    if (r.status === "queued") return;
    const kept = this.ownerQueued.get(id);
    this.ownerQueued.delete(id);
    if (kept) {
      if (r.status === "unanswered" && r.reason === "aborted" && !this.isOwnerWithdrawn(id)) this.withdrawn.push(kept);
      return;
    }
    // Not tracked (yet): a submit() may still be awaiting the engine. Remember the outcome for it, bounded.
    this.settledIds.set(id, { status: r.status, ...(r.reason ? { reason: r.reason } : {}) });
    if (this.settledIds.size > 200) this.settledIds.delete(this.settledIds.keys().next().value as number);
  }

  /** After an abort settled (nothing running), send the withdrawn owner messages as one next message. */
  private maybeResubmit(): void {
    if (this.withdrawn.length === 0 || this.running || this.resubmitting || this.host.closing()) return;
    // Withdrawn card answers go back as card answers (the model must still get them as the card's answer), ahead of text.
    const answerItem = this.withdrawn.find((i) => i.cardAnswers);
    if (answerItem) {
      this.withdrawn = this.withdrawn.filter((i) => i !== answerItem);
      this.resubmitting = true;
      const cardAnswers = answerItem.cardAnswers!;
      setTimeout(() => {
        this.mayResend()
          .then((may) => {
            if (may) return this.resubmitCardAnswers(cardAnswers);
            this.reopenCards(cardAnswers); // the sub-agent was stopped: an answer must not restart it
          })
          .catch((e) => {
            this.host.onError(e);
            const retry = (answerItem.tries ?? 0) < 1;
            this.emit({
              type: "error",
              ...(this.running ? { turnId: this.running.turnId } : {}),
              message: `Could not re-send your card answer after the abort${retry ? " (will retry once)" : ": the question is open again, please answer it again"}.`,
            });
            if (retry) this.withdrawn.unshift({ ...answerItem, tries: (answerItem.tries ?? 0) + 1 });
            else this.reopenCards(cardAnswers);
          })
          .finally(() => {
            this.resubmitting = false;
            this.maybeResubmit();
          });
      }, 0);
      return;
    }
    const batch = { items: this.withdrawn, started: false, done: Promise.resolve() };
    let finish!: () => void;
    batch.done = new Promise<void>((r) => (finish = r));
    this.withdrawn = [];
    this.resubmitting = true;
    this.inflight = batch;
    const end = (): void => {
      this.resubmitting = false;
      this.inflight = null;
      finish();
      this.maybeResubmit();
    };
    const send = async (): Promise<void> => {
      // (A home thread does not await here: its re-send goes out in the same tick.)
      const stopped = this.isChild && !(await this.mayResend());
      const items = batch.items; // a × may have removed some meanwhile
      if (items.length === 0) return end();
      batch.started = true;
      if (stopped) {
        await this.keepUnread(items);
        return end();
      }
      const text = items.map((i) => i.text).join("\n\n");
      const refs = [...new Map(items.flatMap((i) => [...i.refs]).map((r) => [r.id, r])).values()];
      const typed = items.flatMap((i) => i.typed ?? [i.text]);
      const tries = Math.max(0, ...items.map((i) => i.tries ?? 0));
      const single = items.length === 1 ? items[0] : undefined;
      // Merged with anyone else's words it is not the owner's message; `typed` still carries what the owner wrote.
      const origin = items.find((i) => i.origin !== "owner")?.origin ?? "owner";
      // A child's re-send goes to its own engine (viaManager): the owner entry would take it as newly typed by the owner.
      this.submit(text, "followUp", refs, { origin, resubmit: true, typed, ...(this.isChild ? { viaManager: true } : {}) })
        .then((ack) => {
          if (ack.disposition === "queued" || ack.disposition === "steered") {
            for (const i of items) {
              if (i.origId === undefined) continue;
              this.resentAs.set(i.origId, { id: Number(ack.messageId), merged: items.length > 1 });
              if (this.resentAs.size > 200) this.resentAs.delete(this.resentAs.keys().next().value as number);
            }
          }
        })
        .catch((e) => {
          this.host.onError(e);
          const turnId = this.running?.turnId;
          this.emit({
            type: "error",
            ...(turnId ? { turnId } : {}),
            message: `Could not re-send your message after the abort${tries < 1 ? " (will retry once)" : ""}: ${JSON.stringify(text)}`,
          });
          if (tries < 1) this.withdrawn.unshift({ text, typed, refs, origin, tries: tries + 1, ...(single?.origId !== undefined ? { origId: single.origId } : {}) });
        })
        .finally(end);
    };
    // Deferred: the batch that ended the turn is still being applied.
    setTimeout(() => {
      void send().catch((e) => {
        this.host.onError(e);
        end();
      });
    }, 0);
  }

  /** The sub-agent ended before reading these: keep what the owner typed for a resume, and say what became of them. */
  private async keepUnread(items: QueuedOwner[]): Promise<void> {
    const owned = items.flatMap((i) => i.typed ?? []).filter((t) => t !== ""); // attachments alone: nothing to keep
    const { state, kept } = await this.host.childOwner!.keep(this.summary.id, owned);
    const files = items.some((i) => [...i.refs].length > 0);
    this.sayUnread(state, kept, kept ? owned : items.map((i) => i.text), files);
  }

  /** Tell the owner what became of messages an ended sub-agent never read. */
  sayUnread(state: string, kept: boolean, texts: readonly string[], files = false): void {
    const why = state === "failed" ? "failed" : state === "stopped" ? "was stopped" : "is no longer running";
    const said = JSON.stringify(texts.join("\n\n"));
    this.emit({
      type: "error",
      message: kept
        ? `Not re-sent, because the sub-agent ${why}. Kept${files ? " (without attachments)" : ""}, and delivered if it is resumed: ${said}`
        : `Not re-sent and not kept, because the sub-agent ${why}: ${said}`,
    });
  }

  /** May an abort's re-send go out? Not into a sub-agent that was stopped meanwhile: it would start it again. */
  private async mayResend(): Promise<boolean> {
    if (!this.isChild || !this.host.childOwner) return true;
    return this.host.childOwner.canResend(this.summary.id);
  }

  private reopenCards(cardAnswers: ReadyAnswer[]): void {
    this.cards.reraise(cardAnswers);
    this.cardOps.syncCards();
    this.notify();
  }

  private async resubmitCardAnswers(ready: ReadyAnswer[]): Promise<void> {
    const r = await this.submitTurn({ input: this.cardOps.answerInput(ready), whenBusy: "followUp", cardAnswers: cardAnswersOf(ready) });
    this.trackQueued(r, { text: "", refs: [], cardAnswers: ready });
  }

  private isOwnerWithdrawn(id: number): boolean {
    return this.ownerWithdrawn.has(id) || this.withdrawing.has(id);
  }

  /**
   * Withdraw a queued owner submission (the × on a queued row). conflict once the engine took it (or the row was
   * re-sent merged with others: one of a merged set can't be taken back alone), not_found if unknown.
   */
  async withdraw(messageId: string): Promise<void> {
    let id = Number(messageId);
    // An abort may have settled it already and queued it for resubmission: drop that pending resend.
    const pending = this.withdrawn.findIndex((i) => i.origId === id);
    if (pending >= 0) {
      this.withdrawn.splice(pending, 1);
      this.ownerQueued.delete(id);
      this.queuedInputs.delete(id);
      return;
    }
    // The resend is being sent right now.
    const fl = this.inflight;
    if (fl?.items.some((i) => i.origId === id)) {
      if (!fl.started) {
        fl.items = fl.items.filter((i) => i.origId !== id);
        this.ownerQueued.delete(id);
        this.queuedInputs.delete(id);
        return;
      }
      if (fl.items.length > 1) throw new HttpError("conflict", `submission ${messageId} was re-sent together with other messages`);
      await fl.done; // acked: it is now under a new id (or failed and is pending again)
      return this.withdraw(messageId);
    }
    // Or the resend already went out under a new engine id: withdraw that one.
    const resent = this.resentAs.get(id);
    if (resent !== undefined) {
      if (resent.merged) throw new HttpError("conflict", `submission ${messageId} was re-sent together with other messages`);
      id = resent.id;
    }
    messageId = String(id);
    this.withdrawing.set(id, (this.withdrawing.get(id) ?? 0) + 1); // before the engine acts: its settle event may be pumped before this returns
    let out: string;
    try {
      out = await this.conv.withdraw(messageId);
    } finally {
      const n = (this.withdrawing.get(id) ?? 1) - 1;
      if (n <= 0) this.withdrawing.delete(id);
      else this.withdrawing.set(id, n);
    }
    if (out === "withdrawn") {
      this.ownerWithdrawn.add(id);
      // The cap only evicts settled marks; in-flight attempts live in `withdrawing`.
      if (this.ownerWithdrawn.size > 200) this.ownerWithdrawn.delete(this.ownerWithdrawn.values().next().value as number);
    }
    if (out === "taken") throw new HttpError("conflict", `submission ${messageId} was already taken`);
    if (out === "unknown") throw new HttpError("not_found", `submission ${messageId}`);
    // Forget it, so it is never resubmitted as an aborted owner message.
    this.ownerQueued.delete(id);
    this.queuedInputs.delete(id);
  }

  /** Remember an accepted steer/queue so an abort's withdrawal can re-send it (shared by chat messages and card answers). */
  private trackQueued(r: { messageId: string; disposition: string }, item: QueuedOwner): void {
    if (r.disposition !== "steered" && r.disposition !== "queued") return;
    const id = Number(r.messageId);
    if (!Number.isFinite(id)) return;
    const settled = this.settledIds.get(id);
    this.settledIds.delete(id);
    const tracked = { ...item, origId: item.origId ?? id };
    if (!settled) this.ownerQueued.set(id, tracked);
    else if (settled.status === "unanswered" && settled.reason === "aborted" && !this.isOwnerWithdrawn(id)) {
      // The withdrawal was pumped before this submit returned.
      this.withdrawn.push(tracked);
      this.maybeResubmit();
    }
  }

  // --- stall watchdog ---
  private stallMs(): number {
    return this.host.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS;
  }

  private armWatchdog(delay = this.stallMs()): void {
    clearTimeout(this.stallTimer);
    if (this.stallMs() <= 0 || this.host.closing()) return;
    this.stallTimer = setTimeout(() => this.checkStall(), Math.max(delay, 1));
    this.stallTimer.unref?.();
  }

  private disarmWatchdog(): void {
    clearTimeout(this.stallTimer);
    this.stallTimer = undefined;
  }

  /** A tool call in flight past LONG_TOOL_MS: tell the console (wolf event `thread.tool-running`) and log once per call with the thread id. Re-sent at most every LONG_TOOL_MS per call, whatever stallMs is. */
  private reportLongTools(): void {
    const now = Date.now();
    for (const [callId, t] of this.toolStarts) {
      if (!this.toolsInFlight.has(callId) || now - t.at < LONG_TOOL_MS) continue;
      const last = this.longToolReported.get(callId);
      if (last !== undefined && now - last < LONG_TOOL_MS) continue;
      this.longToolReported.set(callId, now);
      const seconds = Math.round((now - t.at) / 1000);
      if (last === undefined) {
        console.warn(`[thread ${this.summary.id}] tool ${t.name} (${callId}) running for ${seconds}s`);
      }
      try {
        this.host.emitWolf({ type: "thread.tool-running", data: { threadId: this.summary.id, toolName: t.name, callId, seconds } });
      } catch {
        /* observer only */
      }
    }
  }

  private checkStall(): void {
    const turn = this.running;
    if (!turn || this.host.closing()) return;
    const limit = this.stallMs();
    // A tool task running (a long bash command) is not silence from the model: check again later.
    if (this.toolsInFlight.size > 0) {
      this.reportLongTools();
      return this.armWatchdog(limit);
    }
    const idle = Date.now() - this.lastActivity;
    if (idle < limit) return this.armWatchdog(limit - idle);
    const follow = this.ownerQueued.size > 0 || this.withdrawn.length > 0;
    this.emit({
      type: "error",
      turnId: turn.turnId,
      message: `${STALL_ERROR_PREFIX}: no activity for ${Math.round(idle / 1000)}s. Aborting it.${follow ? (this.isChild ? " Queued messages and card answers are sent on if it keeps running; your messages are kept if the sub-agent ends." : " Queued messages and card answers will follow.") : ""}`,
    });
    void this.abort()
      .catch((e) => this.host.onError(e))
      .finally(() => {
        if (this.running?.turnId === turn.turnId) this.armWatchdog(limit);
      });
  }
  // --- end stall watchdog ---

  /** Re-base thread state on an engine snapshot. `initial`: synthesize the in-flight turn into the buffer. */
  private rebase(snap: EngineSnapshot, initial: boolean): void {
    this.resetMessages(snap.entries);
    if (!snap.run) {
      this.running = null;
      return;
    }
    const turnId = `turn-${Number(snap.run.inputs[0])}`;
    // The engine snapshot's `run` is only its input ids: it exposes no start time. So after a wolfd restart mid-turn the
    // turn's timer restarts at the resume (the first rebase), not at the original start.
    if (initial) {
      this.emit({ type: "turn-start", turnId });
      const partial = textOf(snap.generation?.message);
      if (partial) this.emit({ type: "text-delta", turnId, text: partial });
    } else {
      this.running = { turnId, startedAt: this.running?.turnId === turnId ? this.running.startedAt : new Date().toISOString() };
    }
    // A tool still executing in the snapshot (reattach / resync) must not look like model silence.
    this.toolArgs.clear();
    const live = ((snap as unknown as { tools?: Array<{ callId: string; name?: string; toolName?: string; status?: string }> }).tools ?? []).filter(
      (t) => t.status !== "done",
    );
    this.toolsInFlight = new Set(live.map((t) => t.callId));
    // The start time is unknown after a resync: count from now, keeping what we already knew.
    const known = this.toolStarts;
    this.toolStarts = new Map(live.map((t) => [t.callId, known.get(t.callId) ?? { name: String(t.name ?? t.toolName ?? "tool"), at: Date.now() }]));
    this.longToolReported = new Map([...this.longToolReported].filter(([id]) => this.toolStarts.has(id)));
    this.lastActivity = Date.now();
  }

  private resetMessages(entries: EngineSnapshot["entries"]): void {
    this.messages = messagesFromEntries(entries);
    this.seenEntries = new Set(entries.map((e) => e.id));
    this.cards.reset(entries);
    // The first baseline (attach) announces nothing: a connection's baseline carries the pending cards.
    if (this.attached) this.cardOps.syncCards();
    else this.cardOps.seedAnnounced();
  }

  /** A descendant's card event also goes on this thread's stream (the parent's sheet queues it). */
  private relayToAncestors(draft: ThreadEventDraft): void {
    for (const a of this.host.ancestorsOf?.(this.summary.id) ?? []) a.emit(draft);
  }

  /** A descendant's card came or went: the parent's needs-you status may have changed. */
  private refreshAncestorStatus(): void {
    for (const a of this.host.ancestorsOf?.(this.summary.id) ?? []) a.syncStatus();
  }

  /** A subagent. Gates `status()`: a child never goes needs-you for its own or its children's cards (the top thread's sheet carries them). */
  get isChild(): boolean {
    return this.summary.kind === "subagent";
  }

  /** Append an entry to this child's ledger (a child only). */
  appendLedger(from: LedgerParty, to: LedgerParty, kind: LedgerKind, text: string): void {
    if (this.isChild) this.host.child?.appendLedger(from, to, kind, text);
  }

  /** This child's ledger entries; undefined for a thread that is not a child. */
  ledger(): LedgerEntry[] | undefined {
    return this.isChild ? this.host.child?.readLedger() : undefined;
  }

  /** Report the token use of one model response (a child only; ignores n <= 0). */
  recordUsage(tokens: number): void {
    if (this.isChild) this.host.child?.recordUsage(tokens);
  }

  /** Thread status is derived; announce it whenever the derivation changes. */
  private syncStatus(): void {
    if (this.holdStatus > 0) return;
    const status = this.status();
    if (status === this.lastStatus) return;
    this.lastStatus = status;
    this.host.emitWolf({ type: "thread-status", threadId: this.summary.id, status });
  }

  private applyMapped(events: MappedEvent[]): void {
    for (const ev of events) {
      if (ev.type === "resync") {
        if (ev.snapshot) this.rebase(ev.snapshot, false);
        if (ev.correction) this.replay.correct(ev.correction, (d) => this.emit(d));
        this.replay.broadcast(this.replay.snapshot());
        this.notify();
      } else this.emit(ev);
    }
  }

  private emit(draft: ThreadEventDraft): void {
    if (draft.type === "turn-start") {
      // Messages stored since the last turn ended (the owner's text that starts this turn) stay replayable.
      this.replay.beginTurn();
      // A card-answer turn counts from the answer (the thread was busy from then). Otherwise now. The event carries it so
      // live and replayed streams (the buffer) give the console the server's clock.
      const startedAt = this.answer.startedAt ?? new Date().toISOString();
      draft = { ...draft, startedAt };
      this.running = { turnId: draft.turnId, startedAt };
      this.turnStarts++;
      this.cutFlag.on = false;
      this.lastActivity = Date.now();
      this.toolsInFlight.clear();
      this.toolStarts.clear();
      this.longToolReported.clear();
      this.toolArgs.clear();
      this.armWatchdog();
    }
    const actor: Actor = draft.type === "turn-start" ? OPERATOR : draft.type === "error" ? SYSTEM : { id: this.host.name, kind: "wolf" };
    const full = stampEvent(draft, { threadId: this.summary.id, id: this.replay.nextId(), actor });
    this.replay.push(full);
    if (draft.type === "turn-end") {
      this.running = null;
      this.disarmWatchdog();
      this.toolsInFlight.clear();
      this.toolStarts.clear();
      this.longToolReported.clear();
      this.toolArgs.clear();
      this.flushPendingTier();
    }
    this.replay.broadcast(full);
    if (draft.type === "card-settled" && this.held.length > 0) queueMicrotask(() => this.held.drain());
    for (const o of [...this.observers]) {
      try {
        o(full);
      } catch (e) {
        this.host.onError(e);
      }
    }
    this.notify();
  }

  private notify(): void {
    this.syncStatus();
    for (const w of [...this.waiters]) w();
  }

  /** Resolves when `pred` holds (checked after every pump event) or after the settle timeout (which warns, naming `label`). */
  private waitFor(pred: () => boolean, label = "condition"): Promise<void> {
    if (pred()) return Promise.resolve();
    const t0 = Date.now();
    return new Promise((resolve) => {
      const done = () => {
        if (!pred()) return;
        clearTimeout(timer);
        this.waiters.delete(done);
        resolve();
      };
      const timer = setTimeout(() => {
        console.warn(`waitFor settle timeout: thread ${this.summary.id} gave up waiting for ${label} after ${Date.now() - t0}ms`);
        this.waiters.delete(done);
        resolve();
      }, this.host.settleMs);
      this.waiters.add(done);
    });
  }

  status(): ThreadStatus {
    // While an answer is submitted the thread is busy (needs-you never blips through idle); the dot and the
    // list/baseline agree because both read pending().
    return this.running || this.answer.count > 0
      ? "busy"
      : !this.isChild && (this.cards.pendingAll().length > 0 || this.descendantCards().length > 0)
        ? "needs-you"
        : "idle";
  }

  /** Pending cards of every thread below this one. */
  private descendantCards(): PendingCard[] {
    return (this.host.descendantsOf?.(this.summary.id) ?? []).flatMap((d) => d.cards.pendingAll());
  }

  /** `turnStartedAt`: the running turn's start, or the start of the card answer that is about to begin one. */
  private turnStartedField(): { turnStartedAt?: string } {
    const at = this.running?.startedAt ?? (this.answer.count > 0 ? this.answer.startedAt : null);
    return at ? { turnStartedAt: at } : {};
  }

  threadSummary(): AnyThreadSummary {
    const base = this.isChild ? (this.host.child?.summary() ?? this.summary) : this.summary;
    const closed = this.isChild ? this.host.child?.closed() : undefined;
    return {
      ...base,
      ...closed,
      status: this.status(),
      ...this.turnStartedField(),
      ...this.boundItemField(),
      ...(this.isChild ? {} : { settings: resolveThreadSettings(this.settings) }),
    };
  }

  // --- feature progress: bound item ---
  /** `boundItem`: the item the conversation is bound to now (read fresh), when it is not the feature the thread was opened for. */
  private boundItemField(): { boundItem?: string } {
    if (!this.host.den || this.isChild) return {};
    const now = this.host.focus.get(this.summary.id)?.itemId;
    return now && now !== this.summary.boundWorkItem ? { boundItem: now } : {};
  }
  // --- end feature progress ---

  /** What thread_review reads, without copying the transcript: the last non-empty assistant text and the labels of this thread's own pending cards (oldest first). */
  reviewView(): { lastReply?: string; openAsks: string[] } {
    const last = [...this.messages].reverse().find((m) => m.role === "assistant" && !m.compaction && m.text.trim());
    const openAsks = this.cards.pending().map((p) => p.card.fields.map((f) => f.label).join(" / "));
    return { ...(last ? { lastReply: last.text } : {}), openAsks };
  }

  /** `opts.limit` absent = the whole transcript; see `pageRange` for the paging rules. Only the page is copied/serialised. */
  detail(opts: { limit?: number; before?: string } = {}): ThreadDetail {
    const den = this.host.den;
    const attachmentsOf = (m: ThreadMessage) => {
      const list = den && m.role === "user" ? attachmentsInText(den, this.summary.id, m.text) : [];
      return list.length ? { attachments: list } : {};
    };
    const ownCards = this.cards.pending();
    const pendingCards = [...ownCards, ...this.descendantCards()]
      .map((c, i) => ({ c, i }))
      .sort((a, b) => Date.parse(a.c.raisedAt) - Date.parse(b.c.raisedAt) || a.i - b.i) // by instant (Z and +00:00 forms mix), stable on ties
      .map((x) => x.c);
    const page = pageRange(this.messages, { ...opts, requiredCallIds: ownCards.map((c) => c.callId) });
    const messages = this.messages.slice(page.start, page.end).map((m) => ({
      ...m,
      // The `{...c}` copy drops messages.ts's per-call WeakMap entries (uncapped args); fine, the copy is output-only.
      ...(m.tools
        ? {
            tools: m.tools.map((c) => {
              if (c.answer && this.cardOps.superseded().delete(c.callId)) this.cardOps.persistSuperseded();
              const pr = c.answer ? undefined : this.cardOps.superseded().get(c.callId);
              return { ...c, ...(pr?.pageAnswers ? { pageAnswers: pr.pageAnswers } : {}), ...(pr ? { pagesDone: pr.pagesDone } : {}) };
            }),
          }
        : {}),
      ...(m.objects ? { objects: m.objects.map((o) => ({ ...o })) } : {}),
      ...attachmentsOf(m),
    }));
    const paged = opts.limit !== undefined ? { hasMore: page.hasMore, ...(page.cursor ? { cursor: page.cursor } : {}) } : {};
    return {
      ...this.threadSummary(),
      messages,
      busy: this.running !== null,
      lastEventId: this.replay.lastId,
      ...(pendingCards.length ? { pendingCards } : {}),
      ...paged,
    };
  }

  /**
   * conv.submit inside the thread's turn context (thread id, and the subagent's name for a child) so Work API writes made by
   * tools of this turn carry x-wolfpack-thread-id / x-wolfpack-subagent. Reaches tools that run in this process's async chain.
   */
  private submitTurn(req: Parameters<EngineConversation["submit"]>[0]): ReturnType<EngineConversation["submit"]> {
    // The one choke point for every model turn of this thread (owner, wakeup, hand-off, resubmit, card answer, subagent, feature child):
    // chat off for the provider means an error event naming the use and a use_off refusal, never a turn.
    assertChatOn(this.host, this.settings.tier, (message) => this.emit({ type: "error", message }));
    const s = this.summary;
    const f = this.host.focus.get(s.id);
    return runInTurnContext(
      {
        threadId: s.id,
        ...(f ? { focus: { workspace: f.workspace, ...(f.itemId ? { itemId: f.itemId } : {}), since: f.since } } : {}),
        ...(s.kind === "subagent" ? { subagent: s.agent ?? s.title } : {}),
      },
      () => this.conv.submit(req),
    );
  }

  /**
   * Where a message comes from, decided by the caller (never by tool names or text): "owner" is the operator typing or
   * speaking (console, Telegram, voice: all enter through the messages route); "agent" is another thread or subagent
   * (reports, thread_message, results); "system" is wolfd itself (notices, hand-off prompts). Only "owner" supersedes an
   * open card. Anything else waits behind it (see `held`).
   */
  async submit(text: string, whenBusy: "steer" | "followUp" | "reject", refs: readonly AttachmentRef[], opts: SubmitOpts): Promise<SubmitAck> {
    const fromOwner = opts.origin === "owner";
    if (fromOwner && !opts.viaManager && this.isChild && this.host.childOwner) return this.host.childOwner.submit(this.summary.id, text, whenBusy, refs);
    // A child delivery carries a unique `[delivery id]` marker: a retry of one already held or being delivered is not sent twice.
    // Other messages are never deduped by text: two identical notices are two messages.
    if (!fromOwner && !opts.resubmit && /\[delivery [^\]]+\]\s*$/.test(text)) {
      const dup = this.held.findByText(text);
      if (dup) return { messageId: dup.id, disposition: "held" };
    }
    // A non-owner message never supersedes an open card: it is held (on disk too) and delivered, in order, once the cards settle.
    if (!fromOwner && !opts.resubmit && this.cards.pending().some((p) => !survivesMessage(p.card))) {
      if (whenBusy === "reject") throw new HttpError("busy", `thread ${this.summary.id} has an open question`);
      const id = this.held.add({
        text,
        whenBusy,
        refs,
        origin: opts.origin as HeldOrigin,
        ...(opts.internal ? { internal: true } : {}),
        ...(opts.viaManager ? { viaManager: true } : {}),
        ...(opts.typed?.length ? { typed: opts.typed } : {}),
      });
      return { messageId: id, disposition: "held" };
    }
    return this.deliver(text, whenBusy, refs, opts);
  }

  private async deliver(text: string, whenBusy: "steer" | "followUp" | "reject", refs: readonly AttachmentRef[], opts: SubmitOpts): Promise<SubmitAck> {
    const fromOwner = opts.origin === "owner";
    await this.configuring;
    const before = this.turnStarts;
    if (!this.isChild && this.host.beforeTurn) {
      try {
        await this.host.beforeTurn(this.summary.id);
      } catch (e) {
        this.host.onError(e);
      }
    }
    const textOnly = text;
    // Only what the owner typed invokes a skill. Its block goes right before the text, so the notes and notices below stay
    // in front; everything else is escaped, so only that block is ever hidden (skill-block.ts).
    const typed = opts.typed ?? (fromOwner ? [text] : []);
    text = (this.host.den ? invokedSkills(this.host.den, typed) : "") + escapeSkillHeaders(text);
    // At a turn boundary (nothing running) an operator/card message carries one coalesced notice of what changed on the
    // bound item. Machine submits (subagent deliveries) leave it for the next one. A slow Work API drops only the task part (the deadline is applied inside taskNotice).
    let notice: PendingNotice | undefined;
    if (!this.running && !this.isChild && !opts.internal && !opts.resubmit && this.host.taskNotice) {
      notice = await fetchNotice(this.host.taskNotice, String(this.conv.id), this.host.taskNoticeDeadlineMs ?? 1500);
    }
    // (Only when idle, re-checked after the await: a turn may have started. A steer/followUp during a run finds nothing
    // pending, the run's first message superseded them, and carries no notice.)
    // A superseded questionnaire (paged ask) always says how far it got, even mid-turn: the owner's partial answers travel with the message.
    const open = this.cards.pending().filter((p) => !survivesMessage(p.card)); // a hand-off confirmation is not superseded
    const pagedNotes = supersededNotes(open.filter((p) => p.card.paged).map((p) => this.cardOps.supersededOf(p)));
    if (this.running) {
      notice = undefined;
      text = escapeSkillHeaders(pagedNotes) + text;
    } else {
      // Order: superseded notes, then the notice, then the text (stripSupersededNotes / stripTaskNotice peel them in that order).
      const notes = supersededNotes(open.map((p) => this.cardOps.supersededOf(p)));
      text = escapeSkillHeaders(notes) + withTaskNotice(escapeSkillHeaders(notice?.text ?? ""), text);
    }
    let input: SubmitOptions["input"] = text;
    // The questionnaires this message supersedes: their drafted images ride along (the note only says they are below).
    // The message's own images come first and are never repeated as drafts; together they stay within one turn's cap.
    const ownIds = new Set(refs.map((r) => r.id));
    const draftParts = this.cardOps.draftImages(this.running ? open.filter((p) => p.card.paged) : open, ownIds, ATTACHMENT_MAX_PER_SUBMIT - ownIds.size);
    if (draftParts.length) input = [{ type: "text", text }, ...draftParts];
    if (refs.length > 0) {
      if (!this.host.den) throw new HttpError("invalid_request", "this wolf has no den to read attachments from");
      try {
        input = [...inlineAttachments(this.host.den, this.summary.id, text, refs), ...draftParts];
      } catch (e) {
        if (e instanceof AttachmentError) throw new HttpError("invalid_request", e.message);
        throw e;
      }
    }
    let r;
    try {
      r = await this.cutFlag.around(ownerSteer(whenBusy, opts), (cut) => this.submitTurn({ input, whenBusy, ...cut }));
    } catch (e) {
      if (e instanceof HttpError) throw e; // use_off from the chat gate in submitTurn
      if (e instanceof EngineBusyError) throw new HttpError("busy", `thread ${this.summary.id} is busy`);
      throw new HttpError("engine_error", e instanceof Error ? e.message : "submit failed");
    }
    notice?.commit();
    if (!opts.internal) this.trackQueued(r, { text: textOnly, typed, refs, origin: opts.origin });
    // An owner message typed mid-turn supersedes the pending cards now (the engine places it later, after the tool round).
    // Only once the engine accepted it: a rejected submit must leave the cards answerable.
    if (fromOwner && !opts.resubmit && (r.disposition === "steered" || r.disposition === "queued")) this.cardOps.supersedePending();
    if (refs.length > 0 && this.host.den) recordSubmissionQuietly(this.host.den, this.summary.id, r.messageId, refs);
    if (r.disposition === "started") await this.waitFor(() => this.turnStarts > before, "the submitted turn to start");
    return { messageId: r.messageId, disposition: r.disposition };
  }

  // --- cards: the card side lives in ThreadCardOps ---
  reviseTarget(callId: string): { usedIds: string[] } | { problem: string } {
    return this.cardOps.reviseTarget(callId);
  }

  saveCardPage(callId: string, page: number, body: SaveCardPageBody): void {
    this.cardOps.saveCardPage(callId, page, body);
  }

  putCardNote(callId: string, body: CardNoteBody): void {
    this.cardOps.putCardNote(callId, body);
  }

  submitCard(callId: string, body: SubmitCardBody = {}): Promise<SubmitAck> {
    return this.cardOps.submitCard(callId, body);
  }

  bindCardText(
    callId: string,
    qid: string,
    text: string,
    attachments: readonly string[] = [],
    multi?: { picked: string[]; others: string[] },
    stepsKey?: string,
  ): void {
    this.cardOps.bindCardText(callId, qid, text, attachments, multi, stepsKey);
  }

  claimClassifierCard(callId: string): void {
    this.cardOps.claimClassifierCard(callId);
  }

  releaseClassifierCard(callId: string): void {
    this.cardOps.releaseClassifierCard(callId);
  }

  supersedePending(): void {
    this.cardOps.supersedePending();
  }

  /** The child is closed: its pending cards are superseded. Only close/discard does this; a child that stops, fails or finishes keeps them (answering one resumes it). */
  closeAsChild(): void {
    this.cardOps.supersedePending(true); // a closed thread keeps no hand-off row either
  }

  /** The question text of this thread's pending cards (oldest first, joined), or undefined when none is open. A synchronous read of the card tracker. */
  askedQuestion(): string | undefined {
    const pending = this.cards.pending();
    return pending.length > 0
      ? pending
          .map((p) => cardQuestionText(p.card))
          .filter(Boolean)
          .join("\n\n")
      : undefined;
  }

  answerCard(callId: string, rawAnswers: CardAnswers, tool?: string): Promise<SubmitAck> {
    return this.cardOps.answerCard(callId, rawAnswers, tool);
  }

  raiseClassifierCard(callId: string, card: Card): void {
    this.cardOps.raiseClassifierCard(callId, card);
  }

  isClassifierCard(callId: string): boolean {
    return this.cardOps.isClassifierCard(callId);
  }

  closeClassifierCard(callId: string, closed: "answered" | "skipped"): void {
    this.cardOps.closeClassifierCard(callId, closed);
  }

  skipCard(callId: string): Promise<SubmitAck> {
    return this.cardOps.skipCard(callId);
  }
  // --- end cards ---

  // ----------------------------------------------------------- stream

  /** The partial reply of the running turn (kept as a thin accessor: stream-property.test reads it). */
  private inFlight(): InFlightPartial | undefined {
    return this.replay.inFlight();
  }

  /** Serve the SSE thread stream (replay buffer, cursor resume, keepalive): see ThreadReplay. */
  stream(req: IncomingMessage, res: ServerResponse, url: URL, boot: string): void {
    this.replay.serve(req, res, url, boot);
  }
}

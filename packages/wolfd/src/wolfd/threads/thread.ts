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
import { applyEntry, messagesFromEntries, newestActivity, replacesCut, turnText, withoutCut } from "./messages.js";
import { invokedSkills } from "../context/skill-command.js";
import { escapeSkillHeaders } from "@wolfpack/engine/notices/skill-block.js";
import { OwnerQueue, type SubmitOpts } from "./queue/owner-queue.js";
import { OwnerCutFlag, ownerSteer } from "./thread-interrupt.js";
import { OwnerStops, StallWatchdog } from "./stall-watchdog.js";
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
import { forgetContext, freezeForSubagent } from "@wolfpack/engine/notices/context-notice.js";
import { CardTracker, holdingBack, sourceOf, type ReadyAnswer, supersededNotes } from "../cards/cards.js";
import { cardAnswersOf, ThreadCardOps, type AnswerState } from "../cards/thread-cards.js";
import { HeldQueue } from "./queue/held-queue.js";
import type { HeldOrigin } from "./queue/held-store.js";
import { ThreadCompaction } from "./thread-compaction.js";
import { ThreadReplay } from "./thread-replay.js";
import { HttpError } from "../http-error.js";
import { RunChat } from "../loops/run-chat.js";
import { memory } from "../adapters/memory.js";
import { cardQuestionText } from "../children/child-text.js";
import type { ThreadChild } from "./thread-child.js";
const { runInTurnContext } = memory();

import { assertChatOn, type ThreadHost, type WolfEventDraft } from "./thread-host.js";
export type { ThreadHost, WolfEventDraft };
const OPERATOR: Actor = { id: "operator", kind: "operator" };
const SYSTEM: Actor = { id: "wolfd", kind: "system" };

/** Tools whose args are kept from start to end for the host's toolEnded hook (the graph hand-off and review events, and kb_search hits). */
const TOOL_END_TOOLS = new Set(["thread_open", "thread_review", "kb_search"]);

export class ThreadRuntime {
  readonly cards: CardTracker;
  private readonly replay: ThreadReplay;
  private readonly compaction: ThreadCompaction;
  private running: { turnId: string; startedAt: string } | null = null;
  private turnStarts = 0;
  /** Newest turn start or end; after a restart, the newest message of the stored history. */
  private lastActiveAt?: string;
  private messages: ThreadMessage[] = [];
  private readonly cutFlag = new OwnerCutFlag();
  ownerInterrupting = (): boolean => this.cutFlag.on;
  private lastActivity = Date.now();
  private toolsInFlight = new Set<string>();
  /** Start time and name of each tool call in flight, for the long-tool report (work-wolfpack-mtoN31X). */
  private toolStarts = new Map<string, { name: string; at: number }>();
  private longToolReported = new Map<string, number>();
  /** Args of top-level tools in flight, by call id, for the end observer. */
  private toolArgs = new Map<string, unknown>();
  private readonly watchdog: StallWatchdog;
  private readonly stops = new OwnerStops();
  private seenEntries = new Set<EngineSnapshot["entries"][number]["id"]>();
  private readonly waiters = new Set<() => void>();
  /** Answers being submitted (see AnswerState); shared with the card side. */
  private readonly answer: AnswerState = { count: 0, startedAt: null };
  /** > 0 while a batch is being applied: thread-status is announced when it ends. */
  private holdStatus = 0;
  private lastStatus: ThreadStatus = "idle";
  private readonly cardOps: ThreadCardOps;
  private readonly ownerQueue: OwnerQueue;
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
    this.replay = new ThreadReplay({
      threadId: summary.id,
      running: () => this.running,
      detail: (page) => this.detail(page),
      closed: () => !!this.summary.closed && !this.ownerRepliedAt,
    });
    this.runChat = new RunChat(
      this,
      host,
      () => this.ownerQueue.retire(),
      (message) => this.emit({ type: "error", message }),
    );
    this.compaction = new ThreadCompaction(conv, summary.id, (compacting) => this.emit({ type: "context-changed", compacting }));
    this.watchdog = new StallWatchdog({
      threadId: summary.id,
      host,
      running: () => this.running,
      lastActivity: () => Math.max(this.lastActivity, conv.heldAt?.() ?? 0),
      toolsInFlight: () => this.toolsInFlight,
      toolStarts: () => this.toolStarts,
      longToolReported: () => this.longToolReported,
      queuedNote: () => this.ownerQueue.note(),
      compacting: () => this.compaction.active,
      stops: this.stops,
      resume:
        summary.kind === "home" || summary.kind === "feature"
          ? (text, unless) => this.submit(text, "reject", [], { origin: "system", internal: true, unless })
          : undefined,
      holdQueued: () => this.ownerQueue.hold(),
      emit: (d) => this.emit(d),
      abort: () => this.abort(),
    });
    this.cards = new CardTracker(summary.id, (card) => sourceOf(card, this.summary));
    this.held = new HeldQueue({
      den: host.den,
      threadId: summary.id,
      pendingCards: () => holdingBack(this.cards.pending()).length,
      deliver: (h) =>
        this.deliver(h.text, h.whenBusy, h.refs, {
          origin: h.origin,
          ...(h.typed ? { typed: h.typed } : {}),
          ...(h.internal ? { internal: true } : {}),
          ...(h.viaManager ? { viaManager: true } : {}),
        }),
      onError: (e) => host.onError(e),
    });
    this.ownerQueue = new OwnerQueue({
      threadId: summary.id,
      conv,
      host,
      isChild: () => this.isChild,
      running: () => this.running,
      submit: (text, refs, opts) => this.submit(text, "followUp", refs, opts),
      resubmitCardAnswers: (ready) =>
        this.submitTurn({ input: this.cardOps.answerInput(ready), whenBusy: "followUp", cardAnswers: cardAnswersOf(ready) }, !!this.ownerRepliedAt),
      reopenCards: (ready) => {
        if (this.runOver && !this.ownerRepliedAt) return;
        this.cards.reraise(ready);
        this.cardOps.syncCards();
        this.notify();
      },
      sayUnread: (state, kept, texts, files, dropped) => this.sayUnread(state, kept, texts, files, dropped),
      emit: (d) => this.emit(d),
    });
    this.cardOps = new ThreadCardOps({
      id: summary.id,
      host,
      tracker: this.cards,
      answer: this.answer,
      running: () => this.running,
      turnStarts: () => this.turnStarts,
      submitTurn: (req) => this.submitTurn(req, !!this.ownerRepliedAt),
      trackQueued: (r, item) => this.ownerQueue.track(r, item),
      waitFor: (pred, label) => this.waitFor(pred, label),
      emit: (d) => this.emit(d),
      notify: () => this.notify(),
      syncStatus: () => this.syncStatus(),
      relayToAncestors: (d) => this.relayToAncestors(d),
      refreshAncestorStatus: () => this.refreshAncestorStatus(),
    });
    this.settings = summary.settings ? resolveThreadSettings(summary.settings) : { ...DEFAULT_THREAD_SETTINGS };
    // A subagent child gets no context notices: its prompt sections just stay as it first showed them.
    if (summary.kind === "subagent" && host.den) freezeForSubagent(host.den, conv.id);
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

  ownerRepliedAt?: string;
  private readonly runChat: RunChat;

  /** A loop run that is over, its sub-agents included, is history: only the owner's reply to the run's own thread starts a turn there. */
  get runOver(): boolean {
    return (this.summary.kind === "loop" && !!this.summary.closed) || !!this.host.child?.ofFinishedLoop();
  }

  /** The loop run just ended: keep what waits on disk unsent and settle its cards. */
  retireRun(): void {
    this.held.close();
    if (this.summary.kind === "loop")
      void this.runChat
        .drop()
        .then(() => this.runChat.sayNotSent())
        .catch((e) => this.host.onError(e));
    this.cardOps.supersedePending(true);
    for (const d of this.host.descendantsOf?.(this.summary.id) ?? []) if (d !== this && d.runOver) d.retireRun();
  }

  /** The transcript still shows a finished run's question; the card itself is gone. So is one skipped after its thread closed. */
  private dropCardsIfOver(): void {
    for (const id of this.cardOps.superseded().keys()) this.cards.discard(id);
    if (this.runOver && !this.ownerRepliedAt) this.cards.dismissUnclaimed(true);
  }

  /** Attach the single watcher and start pumping. */
  async attach(): Promise<void> {
    const w = await this.conv.watch();
    this.watch = w;
    this.rebase(w.snapshot, true);
    // The initial snapshot does not pass through the pump's snapshot branch: pick up a compaction already running.
    this.compaction.setAuto(w.snapshot.compactions);
    this.ownerQueue.seed(w.snapshot.inbox);
    this.attached = true;
    if (!this.runOver) {
      this.ownerQueue.load(); // before the pump: it settles them
      this.held.load();
    } else if (this.ownerRepliedAt) this.ownerQueue.load();
    this.lastStatus = this.status();
    this.hadHistory = w.snapshot.entries.length > 0;
    this.mapper = createEventMapper(w.snapshot);
    this.pump = this.runPump(w);
    if (this.held.length > 0) this.held.drain(); // held before a restart: delivered once no card is pending
    this.ownerQueue.maybeResubmit(); // withdrawn before a restart and not sent again yet
  }

  async close(): Promise<void> {
    this.held.close(); // held messages stay on disk (replayed when the thread loads again)
    this.watchdog.disarm();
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
    if (opts.fromOwner) this.stops.record(this.running?.turnId);
    if (was && opts.fromOwner) this.host.holdDeliveries?.(this.summary.id); // before the turn can end
    await this.conv.abort(opts.fromOwner ? { stop: true } : undefined); // owner Stop: also the short "stopped while…" reply
    if (was) await this.waitFor(() => this.running === null, "the running turn to end");
  }

  /** A steer or follow-up the engine accepted but has not started yet: another run follows the one that is ending. */
  get hasQueuedInput(): boolean {
    return this.ownerQueue.queuedCount > 0 || (this.summary.kind === "loop" && (this.runChat.arriving > 0 || this.ownerQueue.pending()));
  }

  /** Messages the engine accepted at the submit entry and no turn has taken yet (a count only). */
  get waitingCount(): number {
    return this.ownerQueue.queuedCount;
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

  /** Whether one user message both starts with `start` and ends with `end` (a quote of a marker does not count). */
  hasUserMessage(start: string, end: string): boolean {
    return this.messages.some((m) => m.role === "user" && m.text.startsWith(start) && m.text.trimEnd().endsWith(end));
  }

  hasSaid(start: string, end: string): boolean {
    const is = (text: string) => text.startsWith(start) && text.trimEnd().endsWith(end);
    return this.hasUserMessage(start, end) || this.held.holds(is) || this.ownerQueue.holds(is);
  }

  /** Whether a user message contains `needle` (a steer's delivery id: the parent already took it). */
  hasUserText(needle: string): boolean {
    return this.messages.some((m) => m.role === "user" && m.text.includes(needle));
  }

  /** Whether the thread has this input: read, held behind a card, or queued in the engine. */
  hasInput(needle: string): boolean {
    return this.hasUserText(needle) || this.held.holds(needle) || this.ownerQueue.holds(needle);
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
      if (this.running && replacesCut(this.messages, ev)) this.restateTurn(this.running.turnId);
      this.compaction.event(ev);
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
        this.ownerQueue.seed(ev.inbox);
        this.compaction.setAuto(ev.compactions);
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
        this.dropCardsIfOver();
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
      this.ownerQueue.record(ev.record as { id: unknown; status: string; reason?: string });
    }
    this.ownerQueue.maybeResubmit();
  }

  /** Tell the owner what became of messages an ended sub-agent never read. */
  sayUnread(state: string, kept: boolean, texts: readonly string[], files = false, dropped: readonly string[] = []): void {
    const why = state === "failed" ? "failed" : state === "stopped" ? "was stopped" : "is no longer running";
    const said = JSON.stringify(texts.join("\n\n"));
    const lost = dropped.length ? ` Not kept, as you did not write it: ${JSON.stringify(dropped.join("\n\n"))}` : "";
    this.emit({
      type: "error",
      message: kept
        ? `Not re-sent, because the sub-agent ${why}. Kept${files ? " (without attachments)" : ""}, and delivered if it is resumed: ${said}${lost}`
        : `Not re-sent and not kept, because the sub-agent ${why}: ${said}`,
    });
  }

  /** Withdraw a queued owner submission: see OwnerQueue.withdraw. */
  withdraw(messageId: string): Promise<void> {
    return this.ownerQueue.withdraw(messageId);
  }

  private restateTurn(turnId: string): void {
    this.replay.restate({
      type: "text-delta",
      turnId,
      text: turnText(this.messages),
      id: 0,
      threadId: this.summary.id,
      at: new Date().toISOString(),
      actor: { id: this.host.name, kind: "wolf" },
    });
    this.replay.broadcast(this.replay.snapshot());
  }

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
      for (const text of [turnText(withoutCut(this.messages)), textOf(snap.generation?.message)]) if (text) this.emit({ type: "text-delta", turnId, text });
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
    this.lastActiveAt = newestActivity(entries, this.lastActiveAt);
    this.cards.reset(entries);
    this.dropCardsIfOver();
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
      this.lastActiveAt = startedAt;
      this.cutFlag.on = false;
      this.lastActivity = Date.now();
      this.toolsInFlight.clear();
      this.toolStarts.clear();
      this.longToolReported.clear();
      this.toolArgs.clear();
      this.watchdog.arm();
    }
    const actor: Actor = draft.type === "turn-start" ? OPERATOR : draft.type === "error" ? SYSTEM : { id: this.host.name, kind: "wolf" };
    const full = stampEvent(draft, { threadId: this.summary.id, id: this.replay.nextId(), actor });
    this.replay.push(full);
    if (draft.type === "turn-end") {
      this.running = null;
      this.lastActiveAt = new Date().toISOString();
      this.watchdog.disarm();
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
      ...(this.isChild ? {} : { settings: resolveThreadSettings(this.settings), ...(this.lastActiveAt ? { lastActiveAt: this.lastActiveAt } : {}) }),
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
    const unanswered = this.cards.pending().filter((p) => !p.heldAnswer && !p.heldSkip); // held for a sibling: no longer asked
    const openAsks = unanswered.map((p) => p.card.fields.map((f) => f.label).join(" / "));
    return { ...(last ? { lastReply: last.text } : {}), openAsks };
  }

  /** `opts.limit` absent = the whole transcript; see `pageRange` for the paging rules. Only the page is copied/serialised. */
  detail(opts: { limit?: number; before?: string; since?: string; strip?: boolean } = {}): ThreadDetail {
    const den = this.host.den;
    const attachmentsOf = (m: ThreadMessage) => {
      const list = den && m.role === "user" ? attachmentsInText(den, this.summary.id, m.text) : [];
      return list.length ? { attachments: list } : {};
    };
    const ownCards = this.cards.pending();
    const pendingCards = [...this.cards.pendingAll(), ...this.descendantCards()]
      .map((c, i) => ({ c, i }))
      .sort((a, b) => Date.parse(a.c.raisedAt) - Date.parse(b.c.raisedAt) || a.i - b.i) // by instant (Z and +00:00 forms mix), stable on ties
      .map((x) => x.c);
    const all = this.running ? withoutCut(this.messages) : this.messages;
    const page = pageRange(all, { ...opts, requiredCallIds: ownCards.map((c) => c.callId) });
    const messages = all.slice(page.start, page.end).map((m) => ({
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
    const paged = opts.limit !== undefined || opts.since !== undefined ? { hasMore: page.hasMore, ...(page.cursor ? { cursor: page.cursor } : {}) } : {};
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
  private submitTurn(req: Parameters<EngineConversation["submit"]>[0], fromOwner: boolean): ReturnType<EngineConversation["submit"]> {
    // The one choke point for every model turn of this thread (owner, wakeup, hand-off, resubmit, card answer, subagent, feature child):
    // chat off for the provider means an error event naming the use and a use_off refusal, never a turn.
    assertChatOn(this.host, this.settings.tier, (message) => this.emit({ type: "error", message }));
    const s = this.summary;
    if (this.runOver && !(fromOwner && s.kind === "loop")) this.refuseAsFinished();
    const f = this.host.focus.get(s.id);
    return runInTurnContext(
      {
        threadId: s.id,
        ...(f ? { focus: { workspace: f.workspace, ...(f.itemId ? { itemId: f.itemId } : {}), since: f.since } } : {}),
        ...(s.kind === "subagent" ? { subagent: s.agent ?? s.title } : {}),
      },
      async () => {
        let stops = this.stops.inTurn;
        const r = await this.runChat.send(() => ((stops = this.stops.inTurn), this.conv.submit(req)));
        if (stops === this.stops.inTurn) this.host.releaseDeliveries?.(s.id); // not one that was on its way when a Stop hit
        return r;
      },
    );
  }

  private refuseAsFinished(): never {
    throw new HttpError("thread_closed", this.summary.closedReason ?? "this loop run is over");
  }

  /**
   * Where a message comes from, decided by the caller (never by tool names or text): "owner" is the operator typing or
   * speaking (console, voice: all enter through the messages route); "agent" is another thread or subagent
   * (reports, thread_message, results); "system" is wolfd itself (notices, hand-off prompts). Only "owner" supersedes an
   * open card. Anything else waits behind it (see `held`).
   */
  async submit(text: string, whenBusy: "steer" | "followUp" | "reject", refs: readonly AttachmentRef[], opts: SubmitOpts): Promise<SubmitAck> {
    const fromOwner = opts.origin === "owner";
    const mayReply = fromOwner && this.summary.kind === "loop" && (!!this.ownerRepliedAt || !opts.resubmit);
    if (this.runOver && !mayReply) this.refuseAsFinished();
    if (fromOwner && !opts.viaManager && this.isChild && this.host.childOwner) return this.host.childOwner.submit(this.summary.id, text, whenBusy, refs);
    // A child delivery carries a unique `[delivery id]` marker: a retry of one already held or being delivered is not sent twice.
    // Other messages are never deduped by text: two identical notices are two messages.
    if (!fromOwner && !opts.resubmit && /\[(delivery|wolf-message|wolf-declined|handoff-row) [^\]]+\]\s*$/.test(text)) {
      const dup = this.held.findByText(text);
      if (dup) return { messageId: dup.id, disposition: "held" };
    }
    // A non-owner message never supersedes an open card: it is held (on disk too) and delivered, in order, once the cards settle.
    if (!fromOwner && !opts.resubmit && holdingBack(this.cards.pending()).length > 0) {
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
    return fromOwner ? this.runChat.arrive(() => this.deliver(text, whenBusy, refs, opts)) : this.deliver(text, whenBusy, refs, opts);
  }

  /** Was a message with this requestId already taken? Ask before submit, which supersedes the open cards. */
  hasRequest(requestId: string): Promise<boolean> {
    return this.conv.hasRequest(requestId);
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
    text = (this.host.den ? invokedSkills(this.host.den, typed, this.runChat.preface()) : "") + escapeSkillHeaders(text);
    // At a turn boundary (nothing running) an operator/card message carries one coalesced notice of what changed on the
    // bound item. Machine submits (subagent deliveries) leave it for the next one. A slow Work API drops only the task part (the deadline is applied inside taskNotice).
    let notice: PendingNotice | undefined;
    if (!this.running && !this.isChild && !opts.internal && !opts.resubmit && this.host.taskNotice) {
      notice = await fetchNotice(this.host.taskNotice, String(this.conv.id), this.host.taskNoticeDeadlineMs ?? 1500);
    }
    // (Only when idle, re-checked after the await: a turn may have started. A steer/followUp during a run finds nothing
    // pending, the run's first message superseded them, and carries no notice.)
    // A superseded questionnaire (paged ask) always says how far it got, even mid-turn: the owner's partial answers travel with the message.
    const open = holdingBack(this.cards.pending()); // a hand-off confirmation is not superseded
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
    if (opts.unless?.()) return { messageId: "", disposition: "held" }; // the owner pressed Stop: nothing is sent
    let r;
    try {
      r = await this.cutFlag.around(ownerSteer(whenBusy, opts), (cut) =>
        this.submitTurn({ input, whenBusy, ...cut, ...(opts.requestId ? { requestId: opts.requestId } : {}) }, fromOwner),
      );
    } catch (e) {
      if (e instanceof HttpError) throw e; // use_off from the chat gate in submitTurn
      if (e instanceof EngineBusyError) throw new HttpError("busy", `thread ${this.summary.id} is busy`);
      throw new HttpError("engine_error", e instanceof Error ? e.message : "submit failed");
    }
    notice?.commit();
    if (fromOwner && this.summary.kind === "loop" && !(await this.runChat.keepLate(r, typed, (id) => this.ownerQueue.takeBack(id))))
      return { messageId: r.messageId, disposition: r.disposition };
    if (!opts.internal) this.ownerQueue.track(r, { text: textOnly, typed, refs, origin: opts.origin });
    // An owner message typed mid-turn supersedes the pending cards now (the engine places it later, after the tool round).
    // Only once the engine accepted it: a rejected submit must leave the cards answerable.
    if (fromOwner && !opts.resubmit && (r.disposition === "steered" || r.disposition === "queued")) this.cardOps.supersedePending();
    if (refs.length > 0 && this.host.den) recordSubmissionQuietly(this.host.den, this.summary.id, r.messageId, refs);
    if (r.disposition === "started" && !opts.ackOnAccept) await this.waitFor(() => this.turnStarts > before, "the submitted turn to start");
    this.runChat.sayNotSent(); // once the turn is under way: the stream drops what was said before it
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

  raiseClassifierCard(callId: string, card: Card, raisedAt?: string): void {
    this.cardOps.raiseClassifierCard(callId, card, raisedAt);
  }

  isClassifierCard(callId: string): boolean {
    return this.cardOps.isClassifierCard(callId);
  }

  closeClassifierCard(callId: string, closed: "answered" | "skipped"): void {
    this.cardOps.closeClassifierCard(callId, closed);
  }

  dismissCard(callId: string): SubmitAck {
    return this.cardOps.dismissCard(callId);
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

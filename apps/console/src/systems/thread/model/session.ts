// The session of one thread: what the page reads (messages, status, paging) and what it does (send, steer, abort, load earlier).
// It grows from `reduceThread` (events fold into a ThreadView) and `runThreadWatch` (which feeds it); it replaces neither.
// The class is plain state with no React, so it is testable against a fake ThreadApi. `useThreadSession` is the thin hook over it.
import type { Attachment, CardAnswers, PendingCard, ThreadDetail, ThreadEvent, ThreadMessage } from "@wolfpack/protocol";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { getNewestPage, runThreadWatch, type ThreadApi, type WatchState } from "../api";
import { activityLabel, emptyThreadView, reduceThread, viewFromDetail, type LiveTurn, type ThreadView } from "./index";
import { projectMessages, userText } from "./project";
import { cardsOfThread, closedOf, type CardCall } from "./thread-cards";
import { sessionEntry } from "./session-registry";
import type { ViewMessage } from "./view-types";

/** The graduation approvals still running per api client, by card: their picks and what stops the poller. */
const approvals = new WeakMap<ThreadApi, Map<string, { ids: string; ctl: AbortController }>>();

/** ready: idle. submitted: a send went out and no output yet. streaming: output is arriving. error: the stream gave up. */
export type SessionStatus = "ready" | "submitted" | "streaming" | "error";

/** A submit the wolf has not taken yet: drawn as a "Queued" row above the bar, never in the transcript. */
export interface QueuedRow {
  id: string;
  kind: "message" | "answers";
  text: string;
  /** `answers` rows: how many pages were answered. */
  pages?: number;
  /** `message` rows: the images sent with it (shown as thumbnails). */
  attachments?: Attachment[];
  /** The wolf can drop this row (its submit is acked as queued): the stack shows the withdraw button only then. */
  removable?: boolean;
}

export interface SessionSnapshot {
  /** Oldest first: messages not yet acked as taken (unacked or queued) and card answers still on the wire. */
  queuedRows: QueuedRow[];
  /** Null until the first snapshot or detail arrives. */
  thread: ThreadView["thread"];
  messages: ViewMessage[];
  status: SessionStatus;
  /** The status line while a turn runs (Thinking…, Writing bash…, Running bash…, Working…); null otherwise. */
  activity: string | null;
  /** A failed send, a stream that gave up, or the server's own error event. */
  error: { message: string } | null;
  /** Not an error: the message is queued ("will send when the turn finishes"). */
  note: string | null;
  hasMore: boolean;
  loadingEarlier: boolean;
  /** How many earlier (paged-in) messages precede the newest page. */
  earlierCount: number;
  cards: ThreadView["cards"];
  /** Asks that have closed (answered, skipped, replaced), by call id: what the transcript draws as records (TH-01.25, TH-12.8). */
  settled: Record<string, CardCall>;
  /** A card answer was steered into the running turn: set until turn-end, or until its card is superseded. */
  sendPending: boolean;
  connection: WatchState;
  /** Counts the wolf's `context-changed` announcements (a compaction began or ended): read the context again when it changes. */
  contextRev: number;
  /** The failure that ended the load or the stream, as thrown (the page tells "not found" from the rest). */
  loadError: unknown;
}

/** What a withdraw came to: `withdrawn` carries the message to put back in the field; `taken` = the wolf has it (409) or it is gone (404). */
export type WithdrawResult = { outcome: "withdrawn"; text: string; attachments?: Attachment[] } | { outcome: "taken" } | { outcome: "failed" };

export interface SendInput {
  text: string;
  attachments?: Attachment[];
  /** Which consumer sent it (a shared session has several): only that consumer's refusal callback runs. Unset: all of them. */
  origin?: object;
}

export interface SessionOptions {
  api: ThreadApi;
  id: string;
  /** A turn ended (its refetch of the newest page follows). */
  onTurnSettled?: () => void;
  /** A send was refused: the composer gets the text back. */
  onSendFailed?: (text: string, attachments?: Attachment[]) => void;
}

/** The optimistic copy of a message this client sent. Lives outside the view, so a snapshot or reconnect never wipes it. */
/** An ack id names the stored entry only in the read path's `entry-<id>` shape; an engine submission id (numeric) never matches. */
function ackEcho(echo: { messageId?: string; acked?: boolean; queued?: boolean; submissionId?: string }, id: string | undefined, disposition?: string): void {
  // A queued message is stored only when its own turn starts: it stays until then.
  if (disposition === "queued") {
    echo.queued = true;
    if (id) echo.submissionId = id; // what a withdraw names
  } else if (disposition === "held") {
    // Held behind an open card: not taken yet. It stays pending until the record holds it.
  } else echo.acked = true;
  if (id && id.startsWith("entry-")) echo.messageId = id;
}
/**
 * A run's turnId is `turn-<first input id>` and a queued ack's id is its input id; runs start in order. So a turn-start
 * with a lower first id (a replayed or re-announced turn) has not consumed this echo. An id we cannot read: legacy, consumed.
 */
function consumedBy(echo: { submissionId?: string }, turnId: string): boolean {
  const first = /^turn-(\d+)$/.exec(turnId);
  const sub = Number(echo.submissionId);
  if (!first || !echo.submissionId || !Number.isFinite(sub)) return true;
  return Number(first[1]) >= sub;
}
/** The stored text is the echo text, possibly behind notes the server put in front (superseded questionnaires). */
const endsWithText = (stored: string, want: string): boolean => stored === want || (want !== "" && stored.endsWith(want));

interface Echo {
  readonly id: string;
  /** Submit order: a restored row goes back by this. */
  seq: number;
  readonly text: string;
  readonly attachments?: Attachment[];
  /** Its transcript row, built once so the row skips rendering; everything it draws is readonly above. */
  message?: ThreadMessage;
  /** Set when the ack names the server's message. */
  messageId?: string;
  /** The submit was acked (so it is no longer pending). */
  acked?: boolean;
  /** Acked as queued: not stored until a later turn starts. */
  queued?: boolean;
  /** The submit ack's id of a queued message: the withdraw route's `messageId`. */
  submissionId?: string;
  /** Ids that were in the record when the echo was made: those can never be its server copy. */
  known: Set<string>;
}

export const BUSY_TEXT = "A turn is already running — try again in a moment.";
const QUEUED = /will send when the turn finishes/i;
const LOCAL_LIVE = "live-";

type Failure = { kind: "note" | "error"; text: string };

function failureOf(e: unknown): Failure {
  const err = e as { message?: unknown; status?: unknown; code?: unknown } | null;
  const message = typeof err?.message === "string" && err.message !== "" ? err.message : "Could not send the message";
  if (QUEUED.test(message)) return { kind: "note", text: message };
  if (err?.code === "use_off") return { kind: "error", text: message }; // the server says which key and where to turn it on
  if (err?.status === 409 || err?.code === "busy") return { kind: "error", text: BUSY_TEXT };
  return { kind: "error", text: message };
}

/** A provider failure arrives as `401 {"type":"error","error":{"message":"invalid x-api-key"}}`: show the message, not the JSON. */
function readableError(text: string | null): string | null {
  const m = text === null ? null : /^(\d{3})\s+(\{[\s\S]*\})$/.exec(text);
  if (!m) return text;
  try {
    const inner = (JSON.parse(m[2]!) as { error?: { message?: unknown } }).error?.message;
    return typeof inner === "string" && inner !== "" ? `The provider refused the request (${m[1]}): ${inner.replace(/[.\s]+$/, "")}.` : text;
  } catch {
    return text;
  }
}

const hasMoreOf = (d: { hasMore?: boolean }): boolean | undefined => (typeof d.hasMore === "boolean" ? d.hasMore : undefined);

function cutResumedTurn(row: ThreadMessage, live: LiveTurn): ThreadMessage {
  const first = live.tools[0];
  const tools = row.tools ?? [];
  const i = tools.findLastIndex((t) => t.callId === first?.callId);
  if (i < 0 || !tools.slice(0, i).some((t) => t.card) || !tools.slice(i).every((t, n) => t.callId === live.tools[n]?.callId)) return row;
  const end = tools[i]!.textOffset;
  const own = first!.textOffset;
  if (end === undefined || own === undefined) return row;
  const head = row.text.slice(0, Math.max(0, end - own));
  const sure = end >= own && row.text.slice(head.length, end) === live.text.slice(0, own) && (own === 0 || head === "" || head.endsWith("\n\n"));
  return { ...row, tools: tools.slice(0, i), text: sure ? head.replace(/\n\n$/, "") : row.text };
}

function keepLive(view: ThreadView, detail: ThreadDetail): ThreadView {
  const since = Date.parse(detail.turnStartedAt ?? "");
  const prior = detail.messages.findLast((m) => m.role === "assistant" && m.compaction === undefined && Date.parse(m.at) < since);
  const next = detail.messages[detail.messages.indexOf(prior!) + 1];
  const prompted = next?.role === "user" && !(Date.parse(next.at) > since);
  const messages = detail.messages.flatMap((m) => {
    if (m === prior) return [prompted ? m : cutResumedTurn(m, view.live!)];
    if (m.role !== "assistant" || m.compaction !== undefined || !(Date.parse(m.at) >= since)) return [m];
    const { tools: _t, ...row } = m;
    return m.objects ? [{ ...row, text: "" }] : [];
  });
  return { ...viewFromDetail({ ...detail, messages }), live: view.live, lastEventId: view.lastEventId };
}

const callsOf = (m: ThreadMessage): string => (m.tools ?? []).map((t) => t.callId).join();

function finishedBefore(row: ThreadMessage, loaded: ThreadMessage[], live: LiveTurn | null): boolean {
  const before = loaded.find((m) => m.id === row.id);
  return row.text !== "" && before?.text === row.text && callsOf(before) === callsOf(row) && !live?.text.includes(row.text);
}

function keptWhole(view: ThreadView, row: ThreadMessage): ThreadView {
  const own = new Set(row.tools?.map((t) => t.callId));
  const live = view.live && { ...view.live, tools: view.live.tools.filter((t) => !own.has(t.callId)) };
  return { ...view, messages: [...view.messages, row], live };
}

/** The closed cards of the loaded messages. A call whose card is still pending is not settled. */
function settledOf(messages: ThreadMessage[], pending: ThreadView["cards"]): Record<string, CardCall> {
  const out: Record<string, CardCall> = {};
  const waiting = new Set(pending.map((p) => p.callId));
  for (const [id, call] of Object.entries(cardsOfThread({ messages, pendingCards: pending }).calls)) {
    if (!waiting.has(id) && closedOf(call) !== undefined) out[id] = call;
  }
  return out;
}

/** Event kinds reduceThread folds on its own (the rest schedule a refetch). */
const KNOWN_EVENTS = new Set([
  "snapshot",
  "turn-start",
  "text-delta",
  "thinking-delta",
  "tool-writing",
  "tool-start",
  "tool-update",
  "tool-end",
  "turn-end",
  "error",
  "card-pending",
  "card-settled",
  "message",
  "object-upsert",
  "object-pin",
  "context-changed",
]);

export class ThreadSession {
  private readonly api: ThreadApi;
  private readonly id: string;
  private readonly opts: SessionOptions;
  private view: ThreadView = emptyThreadView;
  /** Paged-in earlier messages, oldest first: everything before the record (a newest page) that it no longer holds. */
  private older: ThreadMessage[] = [];
  private hasMoreValue = false;
  /** An event appended a row to an empty list: stored rows before it may be unread, so it cannot be `resumeSince`. */
  private unread = false;
  private loadingEarlierValue = false;
  private echoes: Echo[] = [];
  /** Echoes whose withdraw is in flight (off the list): still watched, so a restore can tell the wolf ran them meanwhile. */
  private withdrawing = new Set<Echo>();
  private echoSeq = 0;
  /** Card answers on the wire, by call id: the pages answered. */
  private answerRows = new Map<string, number>();
  private status: SessionStatus = "ready";
  private announced = false;
  private localError: string | null = null;
  private note: string | null = null;
  private connection: WatchState = "connecting";
  private contextRev = 0;
  private loadError: unknown = null;
  private sendPending = false;
  /** Cards with an answer or skip on the wire: a second action on one is ignored. */
  private cardsInFlight = new Set<string>();
  private handoffsInFlight = new Map<string, { yes: boolean; done: Promise<void> }>();
  /** Cards the owner answered or skipped: hidden until the server settles them, so a refetch that still lists one (the record only catches up when the turn starts) cannot bring it back. */
  private closedLocal = new Set<string>();
  /** The view unmounted: late replies must not notify. */
  private disposed = false;
  /** The server error text the owner dismissed; hidden until the server says something else. */
  private dismissedServer: string | null = null;
  /** Per-consumer refusal callbacks of a shared session, keyed by the consumer's token. */
  private refusals = new Map<object, (text: string, attachments?: Attachment[]) => void>();
  private listeners = new Set<() => void>();
  private cache: SessionSnapshot | null = null;
  private settledCache: { messages: ThreadMessage[]; cards: ThreadView["cards"]; settled: Record<string, CardCall> } | null = null;

  constructor(opts: SessionOptions) {
    this.opts = opts;
    this.api = opts.api;
    this.id = opts.id;
  }

  /** The thread's Steer setting (default on). Off: a message sent while busy queues (followUp) instead of steering. */
  private steerOn = true;
  setSteer(on: boolean): void {
    this.steerOn = on;
  }

  setDisposed(v: boolean): void {
    this.disposed = v;
  }

  /** A consumer of a shared session registers its refusal callback under its token; returns the removal. */
  addRefusalHandler(token: object, fn: (text: string, attachments?: Attachment[]) => void): () => void {
    this.refusals.set(token, fn);
    return () => void this.refusals.delete(token);
  }

  private refused(text: string, attachments: Attachment[] | undefined, origin?: object): void {
    this.opts.onSendFailed?.(text, attachments);
    if (origin) this.refusals.get(origin)?.(text, attachments);
    else for (const fn of [...this.refusals.values()]) fn(text, attachments);
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  getSnapshot = (): SessionSnapshot => {
    if (this.cache) return this.cache;
    const real = [...this.older, ...this.view.messages];
    const gone = this.absorbedEchoes(real);
    const echoMessages: ThreadMessage[] = this.echoes
      .filter((e) => !gone.has(e.id) && e.acked)
      .map((e) => (e.message ??= { id: e.id, role: "user", text: e.text, at: "", ...(e.attachments?.length ? { attachments: e.attachments } : {}) }));
    const serverError = this.view.error === this.dismissedServer ? null : readableError(this.view.error);
    const queuedRows: QueuedRow[] = [
      ...this.echoes
        .filter((e) => !gone.has(e.id) && !e.acked)
        .map((e): QueuedRow => ({
          id: e.id,
          kind: "message",
          text: e.text,
          ...(e.attachments?.length ? { attachments: e.attachments } : {}),
          ...(e.submissionId && this.api.withdraw ? { removable: true } : {}),
        })),
      ...[...this.answerRows].map(([id, pages]): QueuedRow => ({ id: `answers-${id}`, kind: "answers", text: "Questionnaire answers", pages })),
    ];
    this.cache = {
      queuedRows,
      thread: this.view.thread,
      messages: projectMessages({ messages: [...real, ...echoMessages], live: this.view.live }),
      status: this.status,
      activity: activityLabel(this.view),
      error: (this.localError ?? serverError) ? { message: this.localError ?? serverError! } : null,
      note: this.note,
      hasMore: this.hasMoreValue,
      loadingEarlier: this.loadingEarlierValue,
      earlierCount: this.older.length,
      cards: this.view.cards,
      settled: this.settledFor(real),
      sendPending: this.sendPending,
      connection: this.connection,
      contextRev: this.contextRev,
      loadError: this.loadError,
    };
    return this.cache;
  };

  /** The same object while the messages and pending cards are the same, so the rows that read it do not render again. */
  private settledFor(messages: ThreadMessage[]): Record<string, CardCall> {
    const c = this.settledCache;
    if (c && c.cards === this.view.cards && c.messages.length === messages.length && c.messages.every((m, i) => m === messages[i])) return c.settled;
    const settled = settledOf(messages, this.view.cards);
    this.settledCache = { messages, cards: this.view.cards, settled };
    return settled;
  }

  /** The echoes the record now holds: the acked id wins; otherwise the oldest unabsorbed echo with identical text takes a newer user message. */
  private absorbedEchoes(real: ThreadMessage[]): Set<string> {
    const done = new Set<string>();
    const claimed = new Set<string>();
    const all = [...this.echoes, ...this.withdrawing];
    for (const e of all) {
      if (e.messageId !== undefined && real.some((m) => m.id === e.messageId)) {
        done.add(e.id);
        claimed.add(e.messageId);
      }
    }
    for (const e of all) {
      if (done.has(e.id)) continue;
      const want = e.text.trim();
      const hit = real.find((m) => m.role === "user" && !claimed.has(m.id) && !e.known.has(m.id) && endsWithText(userText(m.text).trim(), want));
      if (hit) {
        done.add(e.id);
        claimed.add(hit.id);
      }
    }
    return done;
  }

  private change(): void {
    const gone = this.absorbedEchoes([...this.older, ...this.view.messages]);
    if (gone.size > 0) {
      this.echoes = this.echoes.filter((e) => !gone.has(e.id));
      for (const e of this.withdrawing) if (gone.has(e.id)) e.acked = true; // its server copy arrived
    }
    this.cache = null;
    this.announceTurn();
    if (this.disposed) return;
    for (const l of [...this.listeners]) l();
  }

  /** The sidebar's instant turn state: `wolfpack:turn-state` tells the window when a turn starts or ends (not on submitted→streaming, nor on error↔ready). The window's own CustomEvent, so a DOM window accepts it. */
  private announceTurn(): void {
    const running = this.status === "submitted" || this.status === "streaming";
    if (running === this.announced) return;
    this.announced = running;
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function")
      window.dispatchEvent(new (window.CustomEvent ?? CustomEvent)("wolfpack:turn-state", { detail: { id: this.id, running } }));
  }

  /** The record becomes the base. Loaded rows it lacks stay before it; if its first row is not loaded, they are dropped and `hasMore` reopens. */
  private swapBase(loadedAll: ThreadMessage[], record: ThreadMessage[], hasMore?: boolean): void {
    const loaded = loadedAll.filter((m) => !m.id.startsWith(LOCAL_LIVE));
    const ids = new Set(record.map((m) => m.id));
    const first = record[0]?.id;
    if (first !== undefined) this.unread = false;
    const joined = first === undefined || loaded.length === 0 || loaded.some((m) => m.id === first);
    if (joined) {
      this.older = loaded.filter((m) => !ids.has(m.id));
      if (this.older.length === 0 && hasMore !== undefined) this.hasMoreValue = hasMore;
    } else {
      this.older = [];
      this.hasMoreValue = hasMore ?? true;
    }
  }

  /** The oldest stored message held, so a snapshot from there covers all that is loaded; undefined asks for the whole one. */
  resumeSince = (): string | undefined => {
    const first = this.older[0] ?? this.view.messages[0];
    return first && !this.unread && !first.id.startsWith(LOCAL_LIVE) ? first.id : undefined;
  };

  /** Drops the locally closed cards a fresh record still lists; one the record no longer lists is settled, so it stops being tracked. */
  private withoutClosed(v: ThreadView): ThreadView {
    if (this.closedLocal.size === 0) return v;
    const listed = new Set(v.cards.map((c) => c.callId));
    for (const id of [...this.closedLocal]) if (!listed.has(id)) this.closedLocal.delete(id);
    return this.closedLocal.size === 0 ? v : { ...v, cards: v.cards.filter((c) => !this.closedLocal.has(c.callId)) };
  }

  /** A thread read through getThread (the detail fallback, or the /api source). */
  applyDetail = (detail: ThreadDetail): void => {
    const loaded = [...this.older, ...this.view.messages];
    const next = detail.busy && this.view.live ? keepLive(this.view, detail) : viewFromDetail(detail);
    this.view = this.withoutClosed(next);
    this.swapBase(loaded, this.view.messages, hasMoreOf(detail));
    this.status = this.view.busy ? "streaming" : this.status === "submitted" ? "submitted" : "ready";
    this.cancelClosedApprovals(detail);
    this.change();
  };

  applyEvent = (event: ThreadEvent): void => {
    if (event.type === "snapshot") {
      const loaded = [...this.older, ...this.view.messages];
      this.view = this.withoutClosed(reduceThread(this.view, event));
      const tail = event.thread.messages.at(-1);
      let movedToLive = this.view.messages.at(-1)?.id === tail?.id ? undefined : tail?.id;
      if (movedToLive !== undefined && finishedBefore(tail!, loaded, this.view.live)) {
        this.view = keptWhole(this.view, tail!);
        movedToLive = undefined;
      }
      this.swapBase(
        loaded.filter((m) => m.id !== movedToLive),
        this.view.messages,
        hasMoreOf(event.thread),
      );
      this.status = this.view.busy ? "streaming" : this.status === "submitted" ? "submitted" : "ready";
      this.cancelClosedApprovals(event.thread);
      this.change();
      return;
    }
    if (event.type === "context-changed") {
      this.contextRev++;
      this.change();
      return;
    }
    const prev = this.view;
    if (event.type === "card-settled") {
      this.closedLocal.delete(event.callId);
      if (event.outcome === "dismissed") this.cancelApproval(event.callId); // a held answer the wolf dropped approves nothing
    } else if (event.type === "card-pending") this.closedLocal.delete(event.card.callId);
    const next = reduceThread(prev, event);
    // Objects (and any kind this build does not fold) show on the record: read it again soon.
    if (event.type === "object-upsert" || event.type === "object-pin" || !KNOWN_EVENTS.has(event.type)) this.scheduleRefetch();
    if (next === prev) return;
    this.view = next;
    switch (event.type) {
      case "turn-start":
        // Not streaming yet: nothing has been said. The first delta says so.
        if (this.status === "ready" || this.status === "error") this.status = "submitted";
        for (const e of [...this.echoes, ...this.withdrawing]) if (e.queued && consumedBy(e, event.turnId)) e.acked = true; // its turn has started: the next refetch holds it
        break;
      case "text-delta":
      case "thinking-delta":
      case "tool-writing":
      case "tool-start":
      case "tool-update":
      case "tool-end":
        if (next.live !== prev.live) this.status = "streaming";
        break;
      case "card-settled":
        if (event.closed === "superseded") this.sendPending = false;
        this.scheduleRefetch();
        break;
      case "message":
        if (prev.messages.length === 0 && this.older.length === 0) this.unread = true;
        break;
      case "turn-end":
        this.status = "ready";
        this.sendPending = false;
        void this.settle();
        break;
      default:
    }
    this.change();
  };

  /** The turn ended: refetch the newest page so the local copy gives way to the server's (real ids, the user's message). */
  private async settle(): Promise<void> {
    this.opts.onTurnSettled?.();
    const ackedBefore = new Set(this.echoes.filter((e) => e.acked).map((e) => e.id)); // acked after the read began: the read cannot hold it
    try {
      const d = await getNewestPage(this.api, this.id);
      if (this.disposed) return;
      const loaded = [...this.older, ...this.view.messages];
      this.swapBase(loaded, d.messages, hasMoreOf(d));
      this.view = { ...this.view, messages: d.messages };
      this.cancelClosedApprovals(d);
      // The record is fresh: an acked echo it does not hold is stale. A send still waiting for its ack stays.
      this.echoes = this.echoes.filter((e) => !ackedBefore.has(e.id));
      this.change();
    } catch {
      /* the local copy stays; the next snapshot replaces it */
    }
  }

  private refetchTimer: ReturnType<typeof setTimeout> | null = null;

  /** One newest-page read ~300 ms after the last change event; a burst of events reads once. */
  private scheduleRefetch(): void {
    if (this.refetchTimer) clearTimeout(this.refetchTimer);
    this.refetchTimer = setTimeout(() => {
      this.refetchTimer = null;
      if (!this.disposed) void this.refetch();
    }, 300);
  }

  /** Reads the newest page again and lets it replace the local view (a card went away without us seeing how). */
  reload = (): Promise<void> => this.refetch();

  private async refetch(): Promise<void> {
    try {
      const d = await getNewestPage(this.api, this.id);
      if (!this.disposed) this.applyDetail(d);
    } catch {
      /* the next snapshot corrects it */
    }
  }

  private patchCard(callId: string, fn: (c: ThreadView["cards"][number]) => ThreadView["cards"][number]): void {
    this.view = { ...this.view, cards: this.view.cards.map((c) => (c.callId === callId ? fn(c) : c)) };
  }

  private dropCard(callId: string): void {
    this.view = { ...this.view, cards: this.view.cards.filter((c) => c.callId !== callId) };
  }

  /** Runs one answer or skip. One at a time per card; a 404 means the card already settled, so the thread is read again. */
  private async cardAction(
    callId: string,
    call: () => Promise<{ disposition?: string }>,
    held: (c: ThreadView["cards"][number]) => ThreadView["cards"][number],
    rows = 0,
  ): Promise<void> {
    if (this.cardsInFlight.has(callId)) return;
    this.cardsInFlight.add(callId);
    if (rows) this.answerRows.set(callId, rows);
    this.localError = null;
    this.note = null;
    // The card closes at once; the ack only arrives when the turn starts. A copy goes back if the call fails.
    const at = this.view.cards.findIndex((c) => c.callId === callId);
    const copy = at >= 0 ? this.view.cards[at] : undefined;
    if (copy) {
      this.dropCard(callId);
      this.closedLocal.add(callId);
    }
    this.change();
    const restore = () => {
      this.closedLocal.delete(callId);
      if (!copy || this.view.cards.some((c) => c.callId === callId)) return;
      const cards = [...this.view.cards];
      cards.splice(Math.min(at, cards.length), 0, copy);
      this.view = { ...this.view, cards };
    };
    try {
      const ack = await call();
      this.answerRows.delete(callId);
      if (ack.disposition === "queued") {
        restore();
        this.patchCard(callId, held);
        this.note = "Held until the other cards are answered. You can still change it.";
      } else {
        this.dropCard(callId);
        if (ack.disposition === "steered") {
          this.sendPending = true;
          this.note = "Sent into the running turn.";
        } else if (this.status === "ready") this.status = "submitted";
      }
      this.change();
    } catch (e) {
      this.answerRows.delete(callId);
      if ((e as { status?: unknown } | null)?.status === 404) await this.refetch();
      else {
        restore();
        this.localError = failureOf(e).text;
        this.change();
      }
    } finally {
      this.cardsInFlight.delete(callId);
    }
  }

  /** A paged questionnaire's submit is on the wire (it goes through its own hooks, not `answerCard`): shows the answers row until the returned function runs. */
  trackPendingAnswers = (callId: string, pages: number): (() => void) => {
    const key = `ask-${callId}`;
    this.answerRows.set(key, pages);
    this.change();
    return () => {
      if (!this.answerRows.delete(key)) return;
      this.change();
    };
  };

  /**
   * The one approval step, called once the wolf has taken an answer (or a skip: `{}`) of `pending`. A task_graduate pick is the owner's approval:
   * the offered and picked items graduate with this console's authority. A later answer of the same card replaces the earlier one.
   * The poller outlives this session (the owner may move on); only closing the page stops it, leaving the requests in Needs you.
   */
  approvePicks = (pending: Pick<PendingCard, "callId" | "card" | "raisedAt">, answers: CardAnswers): void => {
    const { card, callId, raisedAt } = pending;
    const wolf = card.meta?.["wolf"];
    if (card.tool !== "task_graduate" || typeof wolf !== "string" || !this.api.approveGraduations) return;
    let byCard = approvals.get(this.api);
    if (!byCard) approvals.set(this.api, (byCard = new Map()));
    const field = card.fields.find((f) => f.id === "picked");
    const offered = new Set(field?.kind === "multi" ? field.options.map((o) => o.value) : []);
    const ids = pickedIds(answers).filter((id) => offered.has(id));
    const key = `${this.id}/${callId}`;
    const before = byCard.get(key);
    if (before?.ids === ids.join()) return;
    this.cancelApproval(callId);
    if (!ids.length) return;
    const ctl = new AbortController();
    byCard.set(key, { ids: ids.join(), ctl });
    void this.api
      .approveGraduations(ids, wolf, raisedAt, ctl.signal)
      .catch(() => console.warn("approveGraduations failed"))
      .finally(() => {
        if (byCard.get(key)?.ctl === ctl) byCard.delete(key);
      });
  };

  private cancelApproval(callId: string): void {
    const byCard = approvals.get(this.api);
    const key = `${this.id}/${callId}`;
    byCard?.get(key)?.ctl.abort();
    byCard?.delete(key);
  }

  /** Stops the polls of cards the record shows superseded or skipped. An answered card, or one the record does not hold, keeps polling. */
  private cancelClosedApprovals(record: Pick<ThreadDetail, "messages" | "pendingCards">): void {
    if (!approvals.get(this.api)?.size) return;
    const { calls, pending } = cardsOfThread(record);
    const waiting = new Set(pending.map((p) => p.callId));
    for (const [callId, call] of Object.entries(calls)) {
      const closed = closedOf(call);
      if (!waiting.has(callId) && (closed === "superseded" || closed === "skipped")) this.cancelApproval(callId);
    }
  }

  /** Answers a pending card. A held answer replaces a held skip. */
  answerCard = (callId: string, answers: CardAnswers): Promise<void> => {
    const pending = this.view.cards.find((c) => c.callId === callId);
    return this.cardAction(
      callId,
      async () => {
        const ack = await this.api.answerCard(this.id, callId, answers);
        if (pending) this.approvePicks(pending, answers);
        return ack;
      },
      (c) => {
        const { heldSkip: _s, ...rest } = c;
        return { ...rest, heldAnswer: answers };
      },
      Object.keys(answers).length,
    );
  };

  /**
   * Answers a hand-off card. Nothing is taken off the cards ahead of the wolf's word (a row card stays listed while its thread opens), and it
   * rejects on failure, after reading the thread again: the row says it, not the thread's error line.
   */
  answerHandoff = (callId: string, yes: boolean): Promise<void> => {
    // One at a time per card. A second press of the same answer gets the first one's outcome; the other answer is refused.
    const running = this.handoffsInFlight.get(callId);
    if (running) return running.yes === yes ? running.done : Promise.reject(new Error("Another answer is on its way."));
    const done = (async () => {
      const answers: CardAnswers = { confirm: { value: yes } };
      this.localError = null;
      this.note = null;
      let disposition: string | undefined;
      // Read before the call: a declined row's card can be gone by the time the answer arrives.
      const row = this.view.cards.find((c) => c.callId === callId)?.card.meta?.["row"] === "handoff";
      try {
        ({ disposition } = await this.api.answerCard(this.id, callId, answers));
      } catch (e) {
        await this.refetch();
        throw e;
      }
      const card = this.view.cards.find((c) => c.callId === callId);
      // A hand-off row's "queued" means the wolf took the answer, not that it is held behind other cards.
      if (row) await this.refetch();
      else if (disposition === "queued") {
        this.patchCard(callId, (c) => {
          const { heldSkip: _s, ...rest } = c;
          return { ...rest, heldAnswer: answers };
        });
        this.note = "Held until the other cards are answered. You can still change it.";
      } else {
        if (card) this.closedLocal.add(callId);
        this.dropCard(callId);
        if (disposition === "steered") {
          this.sendPending = true;
          this.note = "Sent into the running turn.";
        } else if (this.status === "ready") this.status = "submitted";
      }
      this.change();
    })().finally(() => this.handoffsInFlight.delete(callId));
    this.handoffsInFlight.set(callId, { yes, done });
    return done;
  };

  /** Skips a pending card. A held skip replaces a held answer. */
  skipCard = (callId: string): Promise<void> => {
    const pending = this.view.cards.find((c) => c.callId === callId);
    return this.cardAction(
      callId,
      async () => {
        const ack = await this.api.skipCard(this.id, callId);
        if (pending) this.approvePicks(pending, {});
        return ack;
      },
      (c) => {
        const { heldAnswer: _a, ...rest } = c;
        return { ...rest, heldSkip: true };
      },
    );
  };

  setConnection = (state: WatchState): void => {
    this.connection = state;
    if (state === "live" && this.status === "error") {
      this.status = this.view.busy ? "streaming" : "ready";
      this.localError = null;
      this.loadError = null;
    }
    this.change();
  };

  /** The load or the stream gave up. Not an action failure: the page shows it as the connection badge, or as the error state when nothing loaded. */
  fail = (e: unknown): void => {
    this.loadError = e;
    this.status = "error";
    this.change();
  };

  /** A retry of the load starts: the error state gives way to the loading one. */
  restart = (): void => {
    this.loadError = null;
    this.connection = "connecting";
    if (this.status === "error") this.status = "ready";
    this.change();
  };

  clearError = (): void => {
    this.localError = null;
    this.note = null;
    if (this.status === "error") this.status = "ready";
    this.change();
  };

  private addEcho(text: string, attachments?: Attachment[]): Echo {
    const known = new Set([...this.older, ...this.view.messages].map((m) => m.id));
    const echo: Echo = { id: `c_${++this.echoSeq}`, seq: this.echoSeq, text, known, ...(attachments?.length ? { attachments } : {}) };
    this.echoes = [...this.echoes, echo];
    return echo;
  }

  /**
   * The x on a queued row: the row goes at once; the wolf drops the submission. A failure brings the row back (same place) with the
   * error; a 409 means the wolf already took it, so the row stays gone (its text arrives in the transcript with its turn).
   */
  withdraw = async (rowId: string): Promise<WithdrawResult | undefined> => {
    const at = this.echoes.findIndex((e) => e.id === rowId);
    const echo = this.echoes[at];
    if (!echo?.submissionId || !this.api.withdraw) return undefined;
    this.echoes = this.echoes.filter((e) => e !== echo);
    this.withdrawing.add(echo);
    this.change();
    try {
      await this.api.withdraw(this.id, echo.submissionId);
      return { outcome: "withdrawn", text: echo.text, ...(echo.attachments?.length ? { attachments: echo.attachments } : {}) };
    } catch (e) {
      const err = e as { status?: unknown; code?: unknown } | null;
      // 409 taken, 404 unknown: the wolf has it (or it is gone): the row stays gone.
      if (err?.status === 409 || err?.code === "conflict" || err?.status === 404 || err?.code === "not_found") return { outcome: "taken" };
      // Restore only if nothing happened to it meanwhile (its turn started, or its stored copy arrived).
      if (echo.acked) return { outcome: "taken" };
      const i = this.echoes.findIndex((x) => x.seq > echo.seq);
      this.echoes = i < 0 ? [...this.echoes, echo] : [...this.echoes.slice(0, i), echo, ...this.echoes.slice(i)];
      this.localError = failureOf(e).text;
      this.change();
      return { outcome: "failed" };
    } finally {
      this.withdrawing.delete(echo);
    }
  };

  private dropEcho(echo: Echo): void {
    this.echoes = this.echoes.filter((e) => e !== echo);
  }

  /** Starts a turn. Ignored unless ready; a failed stream ("error") does not block it: the submit is its own request. */
  send = async ({ text, attachments, origin }: SendInput): Promise<void> => {
    const t = text.trim();
    if ((this.status !== "ready" && this.status !== "error") || (!t && !attachments?.length)) return;
    this.localError = null;
    this.note = null;
    const echo = this.addEcho(t, attachments);
    const fromError = this.status === "error";
    this.status = "submitted";
    this.change();
    try {
      const body = { input: t, ...(attachments?.length ? { attachments: attachments.map((a) => ({ id: a.id })) } : {}) };
      let ack;
      try {
        ack = await this.api.submit(this.id, { ...body, whenBusy: "reject" });
      } catch (e) {
        // The hub is running a turn this session had not seen yet: steer it, once.
        if (failureOf(e).text !== BUSY_TEXT) throw e;
        ack = await this.api.submit(this.id, { ...body, whenBusy: this.steerOn ? "steer" : "followUp" });
      }
      ackEcho(echo, ack.messageId, ack.disposition);
      // Sent from the error state with the stream still down: no turn event will come to move the status, so read the record instead.
      if (fromError && this.connection !== "live" && this.status === "submitted") {
        this.status = "ready";
        this.scheduleRefetch();
      }
      this.change();
    } catch (e) {
      const f = failureOf(e);
      if (f.kind === "note") {
        this.note = f.text;
      } else {
        this.dropEcho(echo);
        this.status = "ready";
        this.localError = f.text;
        this.refused(t, attachments, origin);
      }
      this.change();
    }
  };

  /** A message into the running turn. The echo goes at once and is dropped if the server refuses. */
  steer = async (text: string, attachments?: Attachment[], origin?: object): Promise<void> => {
    const t = text.trim();
    if (!t && !attachments?.length) return;
    this.localError = null;
    this.note = null;
    const echo = this.addEcho(t, attachments);
    this.change();
    try {
      const ack = await this.api.submit(this.id, {
        input: t,
        whenBusy: this.steerOn ? "steer" : "followUp",
        ...(attachments?.length ? { attachments: attachments.map((a) => ({ id: a.id })) } : {}),
      });
      ackEcho(echo, ack.messageId, ack.disposition);
    } catch (e) {
      const f = failureOf(e);
      if (f.kind === "note") this.note = f.text;
      else {
        this.dropEcho(echo);
        this.localError = f.text;
        this.refused(t, attachments, origin);
      }
    }
    this.change();
  };

  /** The error banner's dismiss button: hides the failed-send or server error; the status is untouched. */
  dismissError = (): void => {
    this.localError = null;
    this.dismissedServer = this.view.error;
    this.change();
  };

  /** Stops the turn. The status changes only at turn-end; a failed abort is silent. */
  abort = async (): Promise<void> => {
    try {
      await this.api.abort(this.id);
    } catch {
      /* the turn is still running; the reader can press stop again */
    }
  };

  /** Loads the page before the first loaded message. Resolves to how many messages it added (0: nothing more, busy, or failed). */
  loadEarlier = async (limit = 50): Promise<number> => {
    const first = this.older[0] ?? this.view.messages[0];
    if (!this.hasMoreValue || this.loadingEarlierValue || !first || this.disposed) return 0;
    this.loadingEarlierValue = true;
    this.change();
    let added = 0;
    try {
      const page = await this.api.getThread(this.id, { limit, before: first.id });
      if (this.disposed) return 0;
      const have = new Set([...this.older, ...this.view.messages].map((m) => m.id));
      const fresh = page.messages.filter((m) => !have.has(m.id));
      added = fresh.length;
      this.older = [...fresh, ...this.older];
      this.hasMoreValue = page.hasMore === true;
    } catch {
      /* the control stays; the reader can retry */
    } finally {
      this.loadingEarlierValue = false;
      if (!this.disposed) this.change();
    }
    return added;
  };
}

/** The session of thread `id`, kept live while the page is mounted. */
export function useThreadSession(
  api: ThreadApi,
  id: string,
  onSendFailed?: SessionOptions["onSendFailed"],
  snapshotWaitMs?: number,
): { session: ThreadSession; snapshot: SessionSnapshot; retry: () => void } {
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  // Held in a ref: a new callback each render must not make a new session.
  const failed = useRef(onSendFailed);
  failed.current = onSendFailed;
  const session = useMemo(() => new ThreadSession({ api, id, onSendFailed: (text, attachments) => failed.current?.(text, attachments) }), [api, id]);
  useEffect(() => {
    // Effects run twice in strict mode: undo the dispose of the first cleanup.
    session.setDisposed(false);
    if (attempt > 0) session.restart();
    const ctl = new AbortController();
    void runThreadWatch({
      api,
      id,
      signal: ctl.signal,
      ...(snapshotWaitMs !== undefined ? { snapshotWaitMs } : {}),
      since: session.resumeSince,
      onDetail: session.applyDetail,
      onEvent: session.applyEvent,
      onState: session.setConnection,
      onError: session.fail,
    });
    return () => {
      session.setDisposed(true);
      ctl.abort();
    };
  }, [session, api, id, attempt, snapshotWaitMs]);
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  return { session, snapshot, retry };
}

/** What a consumer of a shared session sends through: the same session, with its sends tagged so a refusal restores only that consumer's composer. */
function boundTo(session: ThreadSession, token: object): ThreadSession {
  const view = Object.create(session) as ThreadSession;
  view.send = (input) => session.send({ ...input, origin: token });
  view.steer = (text, attachments) => session.steer(text, attachments, token);
  // Without this the setter writes `steerOn` on the view and the shared session keeps its default (steer on).
  view.setSteer = (on) => session.setSteer(on);
  return view;
}

/**
 * The shared session of thread `id`: every view of the thread (a pane, the floating bar) reads one session and one stream, which closes
 * when the last of them unmounts. Same return shape as `useThreadSession`; `session` is this consumer's handle (its refusals come back to `onSendFailed` only).
 */
export function useSharedThreadSession(
  api: ThreadApi,
  id: string,
  onSendFailed?: SessionOptions["onSendFailed"],
  snapshotWaitMs?: number,
): { session: ThreadSession; snapshot: SessionSnapshot; retry: () => void } {
  const entry = useMemo(() => sessionEntry(api, id, snapshotWaitMs), [api, id]); // oxlint-disable-line react-hooks/exhaustive-deps
  const token = useMemo(() => ({}), [entry]); // oxlint-disable-line react-hooks/exhaustive-deps
  const failed = useRef(onSendFailed);
  failed.current = onSendFailed;
  const retryRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    const lease = entry.acquire();
    retryRef.current = lease.retry;
    const off = entry.session.addRefusalHandler(token, (text, attachments) => failed.current?.(text, attachments));
    return () => {
      off();
      retryRef.current = null;
      lease.release();
    };
  }, [entry, token]);
  const retry = useCallback(() => retryRef.current?.(), []);
  const session = useMemo(() => boundTo(entry.session, token), [entry, token]);
  const snapshot = useSyncExternalStore(entry.session.subscribe, entry.session.getSnapshot, entry.session.getSnapshot);
  return { session, snapshot, retry };
}

/** The ids ticked on a multi-select answer (field `picked`). */
function pickedIds(answers: CardAnswers): string[] {
  const v = (answers.picked as { value?: unknown } | undefined)?.value;
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

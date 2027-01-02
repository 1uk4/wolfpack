/**
 * ThreadCardOps: the card side of one thread: announcing card changes, the paged-questionnaire draft routes, answering
 * and skipping cards, supersession by a chat message, and the image parts a card answer carries. ThreadRuntime owns one
 * and keeps the public card methods as one-line delegates. State shared with the pump (the answering count and its start)
 * is the `AnswerState` object; everything else the thread provides comes through `CardsPort`.
 */
import { escapeSkillHeaders } from "@wolfpack/engine/notices/skill-block.js";
import {
  askSupersedeDetail,
  ATTACHMENT_MAX_PER_SUBMIT,
  pageCard,
  stepsKey,
  visibleFields,
  type Card,
  type CardAnswers,
  type CardClosed,
  type CardNoteBody,
  type PendingCard,
  type SaveCardPageBody,
  type SubmitAck,
  type SubmitCardBody,
} from "@wolfpack/protocol";
import { EngineBusyError, type EngineConversation, type SubmitOptions, type ThreadEventDraft } from "@wolfpack/engine/turn";
import { attachmentExists, imageParts } from "../threads/attachments.js";
import { isImageOnly } from "./kinds/types.js";
import { openNotes, supersededNotes } from "@wolfpack/engine/notices/superseded-note.js";
import {
  answerText,
  attachmentIds,
  dropHiddenAnswers,
  questionNumbers,
  survivesMessage,
  validateAnswers,
  type CardTracker,
  type ReadyAnswer,
} from "./cards.js";
import { loadSuperseded, saveSuperseded } from "./superseded-store.js";
import { HttpError } from "../http-error.js";
import type { ThreadHost } from "../threads/thread.js";

/** Answers being submitted: the thread reads busy from the claim until the next turn starts (never idle in between). */
export interface AnswerState {
  count: number;
  /** When the oldest in-progress card answer began: the turn it starts counts from here, so the busy gap has a start time. */
  startedAt: string | null;
}

/** What the card side needs from the thread around it. */
export interface CardsPort {
  readonly id: string;
  readonly host: ThreadHost;
  readonly tracker: CardTracker;
  readonly answer: AnswerState;
  running(): { turnId: string } | null;
  turnStarts(): number;
  submitTurn(req: Parameters<EngineConversation["submit"]>[0]): ReturnType<EngineConversation["submit"]>;
  trackQueued(r: { messageId: string; disposition: string }, item: { text: string; refs: readonly []; cardAnswers?: ReadyAnswer[] }): void;
  waitFor(pred: () => boolean, label?: string): Promise<void>;
  emit(draft: ThreadEventDraft): void;
  notify(): void;
  syncStatus(): void;
  relayToAncestors(draft: ThreadEventDraft): void;
  refreshAncestorStatus(): void;
}

export const cardAnswersOf = (ready: readonly ReadyAnswer[]) => ({
  cards: ready.map(({ callId: id, answers: a, skipped, note }) => ({
    callId: id,
    answers: a,
    ...(skipped ? { skipped } : {}),
    ...(note && (note.text || note.attachments?.length) ? { note } : {}),
  })),
});

/** What a superseded paged card had reached: rides on its card-settled event. */
export interface SettledProgress {
  pageAnswers?: CardAnswers;
  pagesDone: number;
  draft?: CardAnswers;
  /** Stored closes only: the entry that raised the closed card. Absent in older records, which close by call id alone. */
  entry?: number;
}

export class ThreadCardOps {
  private readonly cards: CardTracker;
  private readonly host: ThreadHost;
  private readonly id: string;
  private readonly answer: AnswerState;
  /** Cards announced as pending (card-pending sent, card-settled not yet): the diff base for card events. */
  private readonly announced = new Set<string>();

  constructor(private readonly port: CardsPort) {
    this.cards = port.tracker;
    this.host = port.host;
    this.id = port.id;
    this.answer = port.answer;
  }

  /** The first baseline (attach) announces nothing: a connection's baseline carries the pending cards. */
  seedAnnounced(): void {
    for (const p of this.cards.raisedCards()) this.announced.add(p.callId);
  }

  /**
   * Announce card changes as thread events (so an open thread shows the card without waiting for the turn to settle)
   * and wolf events (so the needs-you list sees every thread). Diffs the tracker against what was announced, so each
   * raise and each settle is announced exactly once whichever path (pump entry, answer ack) sees it first.
   */
  syncCards(closedBy: ReadonlyMap<string, CardClosed> = new Map(), progress: ReadonlyMap<string, SettledProgress> = new Map()): void {
    const live = new Map(this.cards.raisedCards().map((p) => [p.callId, p]));
    for (const callId of [...this.announced]) {
      if (live.has(callId)) continue;
      this.announced.delete(callId);
      const closed = closedBy.get(callId) ?? "answered";
      const outcome = closed === "answered" ? "answered" : "dismissed";
      this.host.emitWolf({ type: "card-settled", threadId: this.id, callId, outcome, closed });
      const withdrawn = this.cards.withdrawn.has(callId) ? { withdrawn: true as const } : {};
      this.port.emit({ type: "card-settled", callId, outcome, closed, ...withdrawn, ...(progress.get(callId) ?? {}) });
      this.port.relayToAncestors({ type: "card-settled", callId, outcome, closed, ...withdrawn });
    }
    for (const [callId, card] of live) {
      if (this.announced.has(callId)) continue;
      this.announced.add(callId);
      this.host.emitWolf({ type: "card-pending", card });
      this.port.emit({ type: "card-pending", card });
      this.port.relayToAncestors({ type: "card-pending", card });
    }
    this.port.refreshAncestorStatus();
  }

  /** A held answer changed: the card is still pending, with the new answer. */
  announceHeld(callId: string): void {
    const card = this.cards.pendingAll().find((p) => p.callId === callId);
    if (!card) return;
    this.port.emit({ type: "card-pending", card });
    this.host.emitWolf({ type: "card-pending", card });
    this.port.relayToAncestors({ type: "card-pending", card });
  }

  /** The cards an outgoing message closes (mid-turn: paged only), its head notes, and the questionnaires it leaves open. */
  messageNotes(owner: boolean, running: boolean): { closing: PendingCard[]; head: string; stays: string[] } {
    const pending = this.cards.pending();
    const closing = pending.filter((p) => !survivesMessage(p.card) && (!running || p.card.paged));
    const stays = owner ? pending.filter((p) => p.card.meta?.stays === true) : [];
    const head =
      supersededNotes(closing.map((p) => this.supersededOf(p))) +
      openNotes(stays.map((p) => ({ callId: p.callId, labels: p.card.fields.map((f) => f.label) })));
    return { closing, head: escapeSkillHeaders(head), stays: stays.map((p) => p.callId) };
  }

  writePast(callIds: readonly string[]): void {
    const ready = this.cards.writePast(callIds);
    if (ready.length) this.resolveCard(ready[0]!.callId, ready).catch((e) => this.host.onError(e));
  }

  supersededOf(p: PendingCard): { tool: string; callId: string; detail?: string; paged?: true } {
    const base = { tool: p.card.tool, callId: p.callId };
    // The partial answers AND the text typed for the current page (draft) travel with the note: a draft is not "unanswered".
    if (!p.card.paged) return base;
    // Only images that will actually travel with the message are mentioned in the note.
    const draft =
      p.draft &&
      (Object.fromEntries(
        Object.entries(p.draft).map(([id, a]) => {
          const { attachments: _drop, ...rest } = a as { attachments?: string[] };
          const live = this.liveAttachments(attachmentIds(a));
          return [id, live.length ? { ...rest, attachments: live } : rest];
        }),
      ) as CardAnswers | undefined);
    return { ...base, paged: true, detail: askSupersedeDetail(p.card, p.pageAnswers, p.reached ?? 0, draft) };
  }

  /** What an ask_revise of `callId` may do now (see CardTracker.reviseTarget). */
  reviseTarget(callId: string): { usedIds: string[] } | { problem: string } {
    const t = this.cards.reviseTarget(callId);
    return "problem" in t ? t : { usedIds: t.usedIds };
  }

  /** The page of a paged card the request names, or the HttpError for an unknown/closed card, a non-paged card or a page out of range. */
  private pagedCard(callId: string, page?: number): PendingCard {
    const pending = this.cards.get(callId);
    if (!pending) {
      // Being submitted right now: conflict, not "unknown card".
      if (this.cards.isClaimed(callId)) throw new HttpError("conflict", `card ${callId} is already being submitted`);
      throw new HttpError("not_found", `card ${callId}`);
    }
    if (!pending.card.paged) throw new HttpError("invalid_request", `card ${callId} is not a paged questionnaire`);
    const n = pending.card.steps?.length ?? 1;
    if (page !== undefined && (!Number.isInteger(page) || page < 0 || page >= n))
      throw new HttpError("invalid_request", `page ${page} is out of range (0-${n - 1})`);
    return pending;
  }

  private checkStepsKey(pending: PendingCard, key: string | undefined): void {
    if (key !== undefined && key !== stepsKey(pending.card))
      throw new HttpError("conflict", `the pages of card ${pending.callId} changed (ask_revise); reload the questionnaire`);
  }

  /** The draft changed: tell every client (card-pending with the full card) and wake waiters. */
  private draftChanged(callId: string): void {
    this.announceHeld(callId);
    this.port.notify();
  }

  /**
   * Save one page of a paged (`ask`) card as a draft and move the cursor (Next / Back). Nothing reaches the agent.
   * Shape only: required answers are checked at submit.
   */
  saveCardPage(callId: string, page: number, body: SaveCardPageBody): void {
    const pending = this.pagedCard(callId, page);
    this.checkStepsKey(pending, body.stepsKey);
    const n = pending.card.steps?.length ?? 1;
    const goto = body.goto ?? Math.min(page + 1, n - 1);
    if (goto >= n) throw new HttpError("invalid_request", `goto ${goto} is out of range (0-${n - 1})`);
    const sub = pageCard(pending.card, page)!;
    const answers = dropHiddenAnswers(sub, body.answers);
    const bad = this.shapeProblem(sub, answers);
    if (bad) throw new HttpError("invalid_request", bad);
    const problem = this.cards.savePage(callId, page, answers, goto);
    if (problem === "not_found") throw new HttpError("not_found", `card ${callId}`);
    if (problem) throw new HttpError("invalid_request", problem);
    this.draftChanged(callId);
  }

  /** Each given answer must be valid for its question (required answers may be missing). */
  private shapeProblem(card: PendingCard["card"], answers: CardAnswers): string | undefined {
    const known = new Set(card.fields.map((f) => f.id));
    const extra = Object.keys(answers).find((k) => !known.has(k));
    if (extra) return `unknown field "${extra}"`;
    for (const f of card.fields) {
      const a = answers[f.id];
      if (a === undefined) continue;
      const bad = validateAnswers({ ...card, fields: [{ ...f, optional: true }] }, { [f.id]: a });
      if (bad) return bad;
    }
    return undefined;
  }

  /** Store (or clear) the owner's note on a paged card. */
  putCardNote(callId: string, body: CardNoteBody): void {
    this.pagedCard(callId);
    const ids = [...new Set(body.attachments ?? [])];
    if (ids.length > 0 && !this.host.den) throw new HttpError("invalid_request", "this wolf has no den to read attachments from");
    const problem = this.cards.setNote(callId, { ...(body.text ? { text: body.text } : {}), ...(ids.length ? { attachments: ids } : {}) }, (id) =>
      attachmentExists(this.host.den!, this.id, id),
    );
    if (problem === "not_found") throw new HttpError("not_found", `card ${callId}`);
    if (problem) throw new HttpError("invalid_request", problem);
    this.draftChanged(callId);
  }

  /**
   * Submit a paged card: ONE card-answer carrying every page's answers and the note. All pages' required questions
   * are checked; the 400 names the missing ones by number and label.
   */
  async submitCard(callId: string, body: SubmitCardBody = {}): Promise<SubmitAck> {
    const pending = this.pagedCard(callId);
    this.checkCardTool(pending, body.tool);
    this.checkStepsKey(pending, body.stepsKey);
    const card = pending.card;
    const last = pageCard(card, pending.pageIndex ?? 0)!;
    const lastAnswers = body.answers && dropHiddenAnswers(last, body.answers);
    const merged = this.cards.mergedAnswers(callId, lastAnswers)!;
    const nums = questionNumbers(card);
    const shown = new Set(visibleFields(card, merged).map((f) => f.id));
    const answers = Object.fromEntries(Object.entries(merged).filter(([id]) => shown.has(id)));
    const missing = card.fields.filter((f) => shown.has(f.id) && !f.optional && answers[f.id] === undefined);
    if (missing.length)
      throw new HttpError(
        "invalid_request",
        `required question${missing.length === 1 ? "" : "s"} not answered: ${missing.map((f) => `Q${nums.get(f.id)} "${f.label}"`).join(", ")}`,
      );
    const bad = validateAnswers(card, answers);
    if (bad) throw new HttpError("invalid_request", bad);
    const noteIds = [...new Set(body.note?.attachments ?? [])];
    if (body.note) {
      if (noteIds.length > 0 && !this.host.den) throw new HttpError("invalid_request", "this wolf has no den to read attachments from");
      const problem = this.cards.setNote(
        callId,
        { ...(body.note.text ? { text: body.note.text } : {}), ...(noteIds.length ? { attachments: noteIds } : {}) },
        (id) => attachmentExists(this.host.den!, this.id, id),
      );
      if (problem && problem !== "not_found") throw new HttpError("invalid_request", problem);
    }
    // Synchronous from here to the claim: a concurrent submit finds the card claimed (409).
    // The on-screen page's answers are saved first, so the restore state (if the submit is withdrawn for good) has them.
    // NOTE: body.note replaces the stored note (setNote above) even if the claim is later released.
    if (lastAnswers) this.cards.savePage(callId, pending.pageIndex ?? 0, lastAnswers, pending.pageIndex ?? 0);
    const ready = this.cards.claimSubmit(callId, answers);
    if (!ready) throw new HttpError("not_found", `card ${callId}`);
    const before = this.port.turnStarts();
    if (this.answer.count++ === 0 && !this.port.running()) this.answer.startedAt = new Date().toISOString();
    this.port.syncStatus();
    try {
      let r;
      try {
        r = await this.port.submitTurn({ input: this.answerInput([ready]), whenBusy: "steer", cardAnswers: cardAnswersOf([ready]) });
      } catch (e) {
        this.cards.release([callId]);
        if (e instanceof EngineBusyError) throw new HttpError("busy", `thread ${this.id} is busy`);
        throw new HttpError("engine_error", e instanceof Error ? e.message : "submit failed");
      }
      this.cards.settle([callId]);
      this.port.trackQueued(r, { text: "", refs: [], cardAnswers: [ready] });
      this.syncCards(new Map([[callId, "answered" as CardClosed]]));
      if (r.disposition === "started") await this.port.waitFor(() => this.port.turnStarts() > before, "the card-answer turn to start");
      return { messageId: r.messageId, disposition: r.disposition };
    } finally {
      if (--this.answer.count === 0) this.answer.startedAt = null;
      this.port.syncStatus();
    }
  }

  /**
   * The model input for card answers: the answer text, plus the images bound to questions and the owner's note.
   * HOW IMAGES REACH THE MODEL: a card answer is delivered as a user message (the engine places it as a card-answer entry
   * whose content is this input), and a user message can carry image parts, exactly like a chat message with attachments
   * (`inlineAttachments`). So the images ride that same user turn, each preceded by a text label naming its question.
   */
  answerInput(ready: readonly ReadyAnswer[]): SubmitOptions["input"] {
    const parts: Exclude<SubmitOptions["input"], string> = [];
    const sendable = ready.map((r) => {
      if (!r.card.paged || r.skipped) return r;
      const answers = { ...r.answers };
      for (const f of r.card.fields) {
        const a = answers[f.id];
        const ids = this.liveAttachments(attachmentIds(a));
        if (!a) continue;
        // Images that cannot be delivered are not mentioned in the text either; an answer that was only images says so.
        const { attachments: _drop, ...rest } = a as { attachments?: string[] };
        const gone = ids.length === 0 && isImageOnly(a as never);
        answers[f.id] = (ids.length ? { ...rest, attachments: ids } : gone ? { ...rest, imagesGone: true } : rest) as typeof a;
        if (ids.length) parts.push(...this.imagesFor(`Images the user attached to the answer of "${f.label}" (call ${r.callId}, question ${f.id}):`, ids));
      }
      const noteIds = this.liveAttachments(r.note?.attachments ?? []);
      if (noteIds.length) parts.push(...this.imagesFor(`Images the user attached to their note (call ${r.callId}):`, noteIds));
      const note = r.note && { ...(r.note.text ? { text: r.note.text } : {}), ...(noteIds.length ? { attachments: noteIds } : {}) };
      return { ...r, answers, ...(note ? { note } : {}) };
    });
    const text = escapeSkillHeaders(answerText(sendable)); // (card labels and answers are never a skill block)
    return parts.length ? [{ type: "text", text }, ...parts] : text;
  }

  /** Of these upload ids, the ones still stored for this thread (a stat each). */
  private liveAttachments(ids: readonly string[]): string[] {
    const den = this.host.den;
    return den ? ids.filter((id) => attachmentExists(den, this.id, id)) : [];
  }

  /** A text label plus the image parts of these (existing) uploads. */
  private imagesFor(label: string, ids: readonly string[]) {
    return this.host.den ? imageParts(this.host.den, this.id, ids, label) : [];
  }

  /** The image parts of the questionnaires' drafted images, labelled per question (a plain message that supersedes them carries these). */
  draftImages(cards: readonly PendingCard[], exclude: ReadonlySet<string>, budget: number) {
    const parts: ReturnType<ThreadCardOps["imagesFor"]> = [];
    const seen = new Set(exclude);
    let left = Math.max(0, budget);
    let omitted = 0;
    for (const p of cards) {
      if (!p.card.paged) continue;
      for (const f of p.card.fields) {
        const fresh = this.liveAttachments(attachmentIds(p.draft?.[f.id])).filter((id) => !seen.has(id));
        const ids = fresh.slice(0, left);
        omitted += fresh.length - ids.length;
        left -= ids.length;
        for (const id of ids) seen.add(id);
        if (ids.length)
          parts.push(...this.imagesFor(`Images the user attached to the unsubmitted answer of "${f.label}" (call ${p.callId}, question ${f.id}):`, ids));
      }
    }
    if (omitted > 0)
      parts.push({
        type: "text" as const,
        text: `${omitted} more image${omitted === 1 ? " was" : "s were"} not sent (the limit is ${ATTACHMENT_MAX_PER_SUBMIT} per message).`,
      });
    return parts;
  }

  /** "Answering Qn": hold typed text and/or uploaded images as that question's answer (not a chat message, supersedes nothing). */
  bindCardText(
    callId: string,
    qid: string,
    text: string,
    attachments: readonly string[] = [],
    multi?: { picked: string[]; others: string[] },
    stepsKey?: string,
  ): void {
    // Same answers as save and note: 409 while the submit is in flight, 409 for other pages than the client saw.
    this.checkStepsKey(this.pagedCard(callId), stepsKey);
    const ids = [...new Set(attachments)];
    if (ids.length > 0 && !this.host.den) throw new HttpError("invalid_request", "this wolf has no den to read attachments from");
    // The tracker checks card, question and kind first, then calls `owned`: the id must be an upload of THIS thread (a stat).
    const problem = this.cards.bindText(callId, qid, text, ids, (id) => attachmentExists(this.host.den!, this.id, id), multi);
    if (problem === "not_found") throw new HttpError("not_found", `card ${callId}`);
    if (problem) throw new HttpError("invalid_request", problem);
    this.announceHeld(callId);
  }

  /** Every card closed without a transcript entry, with its progress, kept on disk (cached here) until its thread is deleted. */
  readonly supersededProgress = new Map<string, SettledProgress>();
  private supersededLoaded = false;

  /** The progress map, loaded once from `<den>/superseded` so it survives a restart. */
  superseded(): Map<string, SettledProgress> {
    if (!this.supersededLoaded) {
      this.supersededLoaded = true;
      if (this.host.den) for (const [k, v] of loadSuperseded(this.host.den, this.id)) this.supersededProgress.set(k, v);
    }
    return this.supersededProgress;
  }

  persistSuperseded(): void {
    if (!this.host.den) return;
    try {
      saveSuperseded(this.host.den, this.id, this.supersededProgress);
    } catch (e) {
      this.host.onError(e);
    }
  }

  /** Ids of cards a chat message superseded (any kind, newest last): a late dismiss of one of these is a no-op, any other unknown card is 404. */
  private readonly supersededIds = new Set<string>();

  private closeSuperseded(ids: readonly string[], progress: ReadonlyMap<string, SettledProgress> = new Map()): void {
    for (const id of ids) this.supersededIds.add(id);
    while (this.supersededIds.size > 200) this.supersededIds.delete(this.supersededIds.values().next().value as string);
    this.syncCards(new Map(ids.map((id): [string, CardClosed] => [id, "superseded"])), progress);
    this.port.notify();
  }

  /** Mark a classifier card as being answered, so a chat message arriving meanwhile cannot close it. */
  claimClassifierCard(callId: string): void {
    this.cards.claimExternal(callId);
  }

  releaseClassifierCard(callId: string): void {
    this.cards.unclaimExternal(callId);
  }

  /** Close every pending card as superseded, now (the later pi.user entry then finds nothing to dismiss). */
  supersedePending(includeSurvivors = false): void {
    // Claimed cards (an answer is mid-submit) are not touched: they end answered/skipped, exactly once.
    // Read the paged cards' progress first: the dismissal drops them, and the settle event carries it to the console.
    const progress = new Map<string, SettledProgress>();
    for (const p of this.cards.pending()) {
      if (!p.card.paged) continue;
      progress.set(p.callId, { ...(p.pageAnswers ? { pageAnswers: p.pageAnswers } : {}), pagesDone: p.reached ?? 0, ...(p.draft ? { draft: p.draft } : {}) });
    }
    const raisedBy = new Map(this.cards.pending().map((p) => [p.callId, this.cards.entryOf(p.callId)]));
    const { ids, heldDiscarded } = this.cards.dismissUnclaimed(includeSurvivors);
    if (ids.length === 0) return;
    if (heldDiscarded.length > 0) {
      const turnId = this.port.running()?.turnId;
      this.port.emit({
        type: "error",
        ...(turnId ? { turnId } : {}),
        message: `Your message replaced ${ids.length === 1 ? "the pending question" : "the pending questions"}; the saved answer${heldDiscarded.length === 1 ? "" : "s"} (call ${heldDiscarded.join(", ")}) ${heldDiscarded.length === 1 ? "was" : "were"} discarded.`,
      });
    }
    const stored = this.superseded();
    for (const id of ids) stored.set(id, { ...(progress.get(id) ?? { pagesDone: 0 }), entry: raisedBy.get(id) });
    const withProgress = [...stored].filter(([, p]) => p.pagesDone > 0 || p.pageAnswers || p.draft);
    for (const [id, { entry }] of withProgress.slice(0, -50)) stored.set(id, { pagesDone: 0, entry });
    this.persistSuperseded();
    this.closeSuperseded(ids, progress);
  }

  /**
   * Answer a pending card. The answer is a submission placed as a card-answer entry: the next turn starts with it as input, and the history folds it
   * onto the call that raised the card. While sibling cards of the turn still wait the answer is held and the ack is `queued`.
   */
  async answerCard(callId: string, rawAnswers: CardAnswers, tool?: string): Promise<SubmitAck> {
    const pending = this.cards.get(callId);
    if (!pending) throw new HttpError("not_found", `card ${callId}`);
    this.checkCardTool(pending, tool);
    // A one-page paged card (a confirm raised through the questionnaire queue) is answered in one shot: same path as its submit.
    if (pending.card.paged) {
      if ((pending.card.steps?.length ?? 1) > 1) throw new HttpError("invalid_request", `card ${callId} has several pages: answer it from its questionnaire`);
      return this.submitCard(callId, { answers: rawAnswers, ...(tool ? { tool } : {}) });
    }
    const bad = validateAnswers(pending.card, rawAnswers);
    if (bad) throw new HttpError("invalid_request", bad);
    const answers = dropHiddenAnswers(pending.card, rawAnswers);
    // Synchronous from here to the claim: a concurrent answer for the same call finds it claimed (404).
    return this.resolveCard(callId, this.cards.answer(callId, answers));
  }

  /** A card wolfd raises itself (the focus classifier, a row): announced like any card, answered by the server, never sent to the agent. Raising a pending id again announces its new content. */
  raiseClassifierCard(callId: string, card: Card, raisedAt?: string): void {
    const again = this.cards.isExternal(callId);
    this.cards.raiseExternal(callId, card, raisedAt);
    this.syncCards();
    if (again) this.announceHeld(callId);
    this.port.notify();
  }

  isClassifierCard(callId: string): boolean {
    return this.cards.isExternal(callId);
  }

  /** The classifier card was answered or skipped: it closes. */
  closeClassifierCard(callId: string, closed: "answered" | "skipped"): void {
    this.cards.closeExternal(callId);
    this.syncCards(new Map([[callId, closed]]));
    this.port.notify();
  }

  /** Skip on a closed thread: the card goes, for good (kept on disk), and the agent is told nothing. A card already gone is a no-op. */
  dismissCard(callId: string): SubmitAck {
    if (this.cards.isExternal(callId)) this.closeClassifierCard(callId, "skipped");
    else if (this.cards.get(callId)) {
      this.superseded().set(callId, { pagesDone: 0, entry: this.cards.entryOf(callId) });
      this.cards.discard(callId);
      this.persistSuperseded();
      this.syncCards(new Map([[callId, "skipped"]]));
      this.port.notify();
    }
    return { messageId: `card-${callId}`, disposition: "queued" };
  }

  /** Skip a pending card: the agent is told, and a skip counts as the card's resolution among its siblings. */
  async skipCard(callId: string): Promise<SubmitAck> {
    const pending = this.cards.get(callId);
    if (!pending) {
      if (!this.supersededIds.has(callId) && !this.supersededProgress.has(callId) && !this.cards.withdrawn.has(callId))
        throw new HttpError("not_found", `card ${callId}`);
      // A stale card a message already superseded: dismissing it from the composer is a no-op, never an error.
      return { messageId: `card-${callId}`, disposition: "queued" };
    }
    // A repeated skip of an already held-skipped card changes nothing: no second announcement.
    if (pending.heldSkip) return { messageId: `card-${callId}`, disposition: "queued" };
    return this.resolveCard(callId, this.cards.skip(callId));
  }

  /** Wrong-card / stale-client guard: a caller that names a tool must name the one that raised the card, else the answer is rejected, logged, and the card stays pending. Clients that send no tool pass. */
  private checkCardTool(pending: PendingCard, tool: string | undefined): void {
    if (tool === undefined || tool === pending.card.tool) return;
    const message = `card ${pending.callId} was raised by "${pending.card.tool}", not "${tool}"; answer not accepted, the card is still pending`;
    console.error(`[wolfd] ${this.id}: ${message}`);
    throw new HttpError("invalid_request", message);
  }

  /** After an answer or skip was recorded: hold it while siblings wait, else submit the whole turn's resolutions. */
  private async resolveCard(callId: string, ready: ReturnType<CardTracker["answer"]>): Promise<SubmitAck> {
    if (!ready) {
      this.announceHeld(callId);
      this.port.notify();
      return { messageId: `card-${callId}`, disposition: "queued" };
    }
    // Sibling cards raised after this answer (same round, moments later) are not waited for: an answer given while the
    // turn still runs is steered at once, so a late sibling's answer arrives separately, each labelled with its card.
    const ids = ready.map((r) => r.callId);
    const before = this.port.turnStarts();
    if (this.answer.count++ === 0 && !this.port.running()) this.answer.startedAt = new Date().toISOString();
    this.port.syncStatus();
    try {
      return await this.submitAnswers(ready, ids, before);
    } finally {
      if (--this.answer.count === 0) this.answer.startedAt = null;
      this.port.syncStatus();
    }
  }

  private async submitAnswers(ready: ReturnType<CardTracker["answer"]> & object, ids: string[], before: number): Promise<SubmitAck> {
    let r;
    try {
      // Mid-turn the answer is steered like a chat message typed then (the engine queues it for the turn's next
      // boundary or its end); idle it starts the turn. "reject" would only matter if a turn began between the two.
      r = await this.port.submitTurn({ input: this.answerInput(ready), whenBusy: "steer", cardAnswers: cardAnswersOf(ready) });
    } catch (e) {
      this.cards.release(ids);
      // Safety net: with whenBusy "steer" the engine never answers busy, so this should be unreachable.
      if (e instanceof EngineBusyError) throw new HttpError("busy", `thread ${this.id} is busy`);
      throw new HttpError("engine_error", e instanceof Error ? e.message : "submit failed");
    }
    this.cards.settle(ids);
    this.port.trackQueued(r, { text: "", refs: [], cardAnswers: ready });
    this.syncCards(new Map(ready.map((c): [string, CardClosed] => [c.callId, c.skipped ? "skipped" : "answered"])));
    if (r.disposition === "started") await this.port.waitFor(() => this.port.turnStarts() > before, "the card-answer turn to start");
    return { messageId: r.messageId, disposition: r.disposition };
  }
}

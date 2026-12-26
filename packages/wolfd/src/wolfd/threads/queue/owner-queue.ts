// Owner messages (and card answers) the engine queued mid-turn: remembered until placed, re-sent after an abort, withdrawable.
import type { EngineConversation, ThreadEventDraft } from "@wolfpack/engine/turn";
import type { AttachmentRef, SubmitAck } from "@wolfpack/protocol";
import type { ReadyAnswer } from "../../cards/cards.js";
import { HttpError } from "../../http-error.js";
import type { ThreadHost } from "../thread-host.js";

/** Who sent a message: see Thread.submit. */
export type SubmitOrigin = "owner" | "agent" | "system";

/** What the queue needs from its thread. */
interface OwnerQueueDeps {
  threadId: string;
  conv: EngineConversation;
  host: ThreadHost;
  isChild(): boolean;
  running(): { turnId: string } | null;
  submit(
    text: string,
    refs: readonly AttachmentRef[],
    opts: { origin: SubmitOrigin; resubmit: true; typed: readonly string[]; viaManager?: true },
  ): Promise<SubmitAck>;
  resubmitCardAnswers(ready: ReadyAnswer[]): Promise<{ messageId: string; disposition: string }>;
  reopenCards(ready: ReadyAnswer[]): void;
  sayUnread(state: string, kept: boolean, texts: readonly string[], files: boolean): void;
  emit(draft: ThreadEventDraft): void;
}

/** An owner submission the engine accepted as queued: a chat message (text, refs) or a card answer (cardAnswers). */
export interface QueuedOwner {
  text: string;
  typed?: readonly string[];
  refs: readonly AttachmentRef[];
  /** Who sent it: a re-send keeps it. Unset for card answers. */
  origin?: SubmitOrigin;
  cardAnswers?: ReadyAnswer[];
  /** The engine id the owner (and the console row) knows this message by; kept across an abort's resubmission. */
  origId?: number;
}

export class OwnerQueue {
  constructor(private readonly deps: OwnerQueueDeps) {}

  private queuedInputs = new Set<number>();
  /** Owner steers/follow-ups the engine accepted as queued (submission id -> what was sent), until placed or withdrawn. */
  private readonly ownerQueued = new Map<number, QueuedOwner>();
  /** Submission ids the engine has placed (or finished): a submit that returns late must not track these. */
  private readonly settledIds = new Map<number, { status: string; reason?: string }>();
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

  get queuedCount(): number {
    return this.queuedInputs.size;
  }

  /** Is anything still waiting to reach the model? */
  pending(): boolean {
    return this.ownerQueued.size > 0 || this.withdrawn.length > 0;
  }

  /** An input submission changed state in the engine. */
  record(r: { id: unknown; status: string; reason?: string }): void {
    if (r.status === "queued") this.queuedInputs.add(Number(r.id));
    else this.queuedInputs.delete(Number(r.id));
    this.settle(r);
  }

  /** Keep owner messages: a queued one that the engine withdraws (abort) is remembered, a placed one is forgotten. */
  private settle(r: { id: unknown; status: string; reason?: string }): void {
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
  maybeResubmit(): void {
    if (this.withdrawn.length === 0 || this.deps.running() || this.resubmitting || this.deps.host.closing()) return;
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
            this.deps.reopenCards(cardAnswers); // the sub-agent was stopped: an answer must not restart it
          })
          .catch((e) => {
            this.deps.host.onError(e);
            const retry = (answerItem.tries ?? 0) < 1;
            const running = this.deps.running();
            this.deps.emit({
              type: "error",
              ...(running ? { turnId: running.turnId } : {}),
              message: `Could not re-send your card answer after the abort${retry ? " (will retry once)" : ": the question is open again, please answer it again"}.`,
            });
            if (retry) this.withdrawn.unshift({ ...answerItem, tries: (answerItem.tries ?? 0) + 1 });
            else this.deps.reopenCards(cardAnswers);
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
      const stopped = this.deps.isChild() && !(await this.mayResend());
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
      this.deps
        .submit(text, refs, { origin, resubmit: true, typed, ...(this.deps.isChild() ? { viaManager: true as const } : {}) })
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
          this.deps.host.onError(e);
          const turnId = this.deps.running()?.turnId;
          this.deps.emit({
            type: "error",
            ...(turnId ? { turnId } : {}),
            message: `Could not re-send your message after the abort${tries < 1 ? " (will retry once)" : ""}: ${JSON.stringify(text)}`,
          });
          if (tries < 1)
            this.withdrawn.unshift({ text, typed, refs, origin, tries: tries + 1, ...(single?.origId !== undefined ? { origId: single.origId } : {}) });
        })
        .finally(end);
    };
    // Deferred: the batch that ended the turn is still being applied.
    setTimeout(() => {
      void send().catch((e) => {
        this.deps.host.onError(e);
        end();
      });
    }, 0);
  }

  /** The sub-agent ended before reading these: keep what the owner typed for a resume, and say what became of them. */
  private async keepUnread(items: QueuedOwner[]): Promise<void> {
    const owned = items.flatMap((i) => i.typed ?? []).filter((t) => t !== ""); // attachments alone: nothing to keep
    const { state, kept } = await this.deps.host.childOwner!.keep(this.deps.threadId, owned);
    const files = items.some((i) => [...i.refs].length > 0);
    this.deps.sayUnread(state, kept, kept ? owned : items.map((i) => i.text), files);
  }

  /** May an abort's re-send go out? Not into a sub-agent that was stopped meanwhile: it would start it again. */
  private async mayResend(): Promise<boolean> {
    if (!this.deps.isChild() || !this.deps.host.childOwner) return true;
    return this.deps.host.childOwner.canResend(this.deps.threadId);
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
      out = await this.deps.conv.withdraw(messageId);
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
  track(r: { messageId: string; disposition: string }, item: QueuedOwner): void {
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

  private async resubmitCardAnswers(ready: ReadyAnswer[]): Promise<void> {
    const r = await this.deps.resubmitCardAnswers(ready);
    this.track(r, { text: "", refs: [], cardAnswers: ready });
  }
}

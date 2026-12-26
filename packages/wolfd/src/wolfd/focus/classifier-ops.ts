/**
 * The focus classifier with wolfd's seams (fast model, focus writes, notes) and its cards.
 */
import { chatBlockFor } from "../threads/chat-block.js";
import { memoryActionsFor } from "../../memory/actions.js";
import { memory } from "../adapters/memory.js";
import { FocusClassifier } from "./classifier.js";
import { type CardAnswers, type SubmitAck } from "@wolfpack/protocol";
import { dropHiddenAnswers, validateAnswers } from "../cards/cards.js";
import { HttpError } from "../http-error.js";
import { ThreadRuntime } from "../threads/thread.js";
import type { WolfServerOptions } from "../lifecycle/options.js";
import type { FocusStore } from "../ports/focus-store.js";
import type { FocusOps } from "./focus-ops.js";
import type { FeatureHandoff } from "../threads/feature-handoff.js";

export interface ClassifierOpsDeps {
  opts: WolfServerOptions;
  threads: Map<string, ThreadRuntime>;
  focus: FocusOps;
  handoff: FeatureHandoff;
  focusStore: FocusStore;
}

/** The focus classifier (needs a den) and the cards it raises after a turn. */
export class ClassifierOps {
  /** The classifier; unset without a den. */
  readonly classifier: FocusClassifier | undefined;
  private seq = 0;

  constructor(private readonly d: ClassifierOpsDeps) {
    if (d.opts.den) this.classifier = this.build(d.opts.den);
  }

  /** The focus classifier with wolfd's seams: the fast model, focus writes, and notes (04-thread.md section 5). */
  private build(den: string): FocusClassifier {
    return new FocusClassifier({
      den,
      focus: this.d.focusStore,
      // A focus on a finished item is stale: the classifier clears it; an unreachable Work API raises nothing.
      itemState: async (id) => {
        const r = await memory().fetchWorkItem(id, this.d.opts.work ?? {});
        if (r.kind === "not_found") return { state: "done" };
        if (r.kind !== "ok") return { state: "unknown" };
        const it = r.item as { archived?: boolean; graduated?: boolean; stage?: string; title?: string };
        return it.archived || it.graduated || it.stage === "shipped" || it.stage === "live" || it.stage === "cancelled"
          ? { state: "done", ...(it.title ? { title: it.title } : {}) }
          : { state: "live" };
      },
      // The classifier is a chat-side call on the fast tier's provider: with Chat off for it, no call (empty reply = stay).
      ...(this.d.opts.classifierModel ? { model: (req) => (chatBlockFor(this.d.opts, "fast") ? Promise.resolve("") : this.d.opts.classifierModel!(req)) } : {}),
      holdStamps: async (threadId, on) =>
        void (await memoryActionsFor(den)
          ?.holdStamps?.(threadId, on)
          .catch(() => undefined)),
      switchFocus: async (threadId, itemId) => {
        const t = this.d.threads.get(threadId);
        if (t) await this.d.focus.moveFocus(t, { itemId });
      },
      fileNote: (itemId, text) => this.d.handoff.noteOnFeature(itemId, text),
    });
  }

  /** A turn of a thread ended: the classifier may raise a card. */
  async classifyAfterTurn(t: ThreadRuntime): Promise<void> {
    const r = await this.classifier?.turnEnd(t.summary.id);
    if (r?.kind !== "card") return;
    const callId = `classifier-${++this.seq}`;
    if (!this.classifier?.slots.has(t.summary.id)) return; // an owner message skipped the slot while the verdict was in flight: no card
    try {
      t.raiseClassifierCard(callId, r.card);
    } catch (e) {
      await this.classifier?.skip(t.summary.id); // the slot was taken by the verdict: free it, or no card is ever raised again
      throw e;
    }
  }

  /** The owner answered (or, without `answers`, skipped) a classifier card. */
  async answerClassifierCard(t: ThreadRuntime, callId: string, answers: CardAnswers | undefined, tool?: string): Promise<SubmitAck> {
    const pending = t.cards.pendingAll().find((p) => p.callId === callId);
    // Rows are external cards too, but only the owner's sign-in decides them, on the hub: nothing here may.
    if (pending?.card.meta?.row !== undefined)
      throw new HttpError("invalid_request", `card ${callId} is decided with your sign-in on the hub (send or decline), not here`);
    if (!pending || !this.classifier) throw new HttpError("not_found", `card ${callId}`);
    if (tool !== undefined && tool !== pending.card.tool)
      throw new HttpError("invalid_request", `card ${callId} was raised by "${pending.card.tool}", not "${tool}"; the card is still pending`);
    if (answers) {
      const bad = validateAnswers(pending.card, answers);
      if (bad) throw new HttpError("invalid_request", bad);
    }
    t.claimClassifierCard(callId);
    try {
      if (answers) await this.classifier.settle(t.summary.id, pending.card.tool, dropHiddenAnswers(pending.card, answers));
      else await this.classifier.skip(t.summary.id);
    } catch (e) {
      t.releaseClassifierCard(callId);
      if (e instanceof HttpError) throw e;
      throw new HttpError("engine_error", e instanceof Error ? e.message : "the card could not be settled");
    }
    t.closeClassifierCard(callId, answers ? "answered" : "skipped");
    return { messageId: `card-${callId}`, disposition: "queued" };
  }
}

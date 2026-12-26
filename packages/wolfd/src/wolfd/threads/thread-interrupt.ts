/** Owner interrupts at the thread: which submits cut the running tools at once, and what is sent again after an abort. */
import type { SubmitOptions } from "@wolfpack/engine/turn";
import type { AttachmentRef } from "@wolfpack/protocol";
import type { ReadyAnswer } from "../cards/cards.js";

/** An owner's own Steer (not a handoff, subagent brief or resubmit) cuts the running tools and delivers at once. */
export function ownerSteer(whenBusy: string, opts: { origin?: string; resubmit?: unknown }): Pick<SubmitOptions, "interrupt"> {
  return whenBusy === "steer" && opts.origin === "owner" && !opts.resubmit ? { interrupt: true } : {};
}

/** Set while an owner steer may be cutting the running tools: the aborted turn-end it causes was requested, not a fault. Cleared when the next turn starts. */
export class OwnerCutFlag {
  on = false;
  async around<R extends { disposition: string }>(
    cut: Pick<SubmitOptions, "interrupt">,
    submit: (cut: Pick<SubmitOptions, "interrupt">) => Promise<R>,
  ): Promise<R> {
    this.on = cut.interrupt === true;
    try {
      const r = await submit(cut);
      if (r.disposition === "steered") this.on = false; // nothing was cut: no aborted turn-end follows
      return r;
    } catch (e) {
      this.on = false;
      throw e;
    }
  }
}

/** A submission the engine accepted as queued: a chat message (text, refs) or a card answer (cardAnswers). */
export interface QueuedOwner {
  text: string;
  refs: readonly AttachmentRef[];
  cardAnswers?: ReadyAnswer[];
  /** Another wolf's message: resent after an abort as an agent's, alone. */
  wolf?: boolean;
  /** The engine id the owner (and the console row) knows this message by; kept across an abort's resubmission. */
  origId?: number;
  tries?: number;
}

/** Send a withdrawn wolf message again as its own turn, retried once. */
export function resubmitAlone(
  item: QueuedOwner,
  d: { submit: (text: string) => Promise<unknown>; onError: (e: unknown) => void; requeue: (item: QueuedOwner) => void; done: () => void },
): void {
  setTimeout(() => {
    d.submit(item.text)
      .catch((e) => {
        d.onError(e);
        if (!item.tries) d.requeue({ ...item, tries: 1 });
      })
      .finally(d.done);
  }, 0);
}

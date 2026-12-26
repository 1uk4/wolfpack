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
  /** Set for a message the owner did not write: resent after an abort under this origin, alone. */
  origin?: "agent" | "system";
  /** Withdrawn by an abort and not sent again yet: kept on file so a restart still sends it. */
  withdrawn?: boolean;
  /** The key it is kept on file under while `withdrawn`. */
  fileId?: number;
  /** The engine id the owner (and the console row) knows this message by; kept across an abort's resubmission. */
  origId?: number;
  tries?: number;
}

/** Send a withdrawn non-owner message again as its own turn, retried once. `lost`: what to show the owner when both tries failed. */
export function resubmitAlone(
  item: QueuedOwner,
  d: { submit: (item: QueuedOwner) => Promise<unknown>; onError: (e: unknown, lost?: string) => void; requeue: (item: QueuedOwner) => void; done: () => void },
): void {
  setTimeout(() => {
    d.submit(item)
      .catch((e) => {
        d.onError(e, item.tries ? "Could not re-send a queued message after the abort: it stays on file and is tried again after a restart." : undefined);
        if (!item.tries) d.requeue({ ...item, tries: 1 });
      })
      .finally(d.done);
  }, 0);
}

/** A message an abort withdrew waits to be sent again. A non-owner one stays on file (`file`) until it has been. */
export function keepWithdrawn(file: Map<number, QueuedOwner>, withdrawn: QueuedOwner[], id: number, item: QueuedOwner): void {
  if (!item.origin) {
    file.delete(id);
    withdrawn.push(item);
    return;
  }
  file.set(id, { ...item, withdrawn: true });
  withdrawn.push({ ...item, fileId: id });
}

/** What a restart found on file, withdrawn and not sent again yet. */
export const stillWithdrawn = (file: Map<number, QueuedOwner>): QueuedOwner[] =>
  [...file].filter(([, i]) => i.withdrawn).map(([fileId, i]) => ({ ...i, fileId }));

/** Send withdrawn card answers as card answers again, retried once; after that the card is raised again. */
export function resubmitCards(
  item: QueuedOwner & { tries?: number },
  d: {
    submit: (ready: ReadyAnswer[]) => Promise<unknown>;
    onError: (e: unknown, retry: boolean) => void;
    requeue: (item: QueuedOwner) => void;
    giveUp: (ready: ReadyAnswer[]) => void;
    done: () => void;
  },
): void {
  setTimeout(() => {
    d.submit(item.cardAnswers!)
      .catch((e) => {
        const retry = (item.tries ?? 0) < 1;
        d.onError(e, retry);
        if (retry) d.requeue({ ...item, tries: (item.tries ?? 0) + 1 });
        else d.giveUp(item.cardAnswers!);
      })
      .finally(d.done);
  }, 0);
}

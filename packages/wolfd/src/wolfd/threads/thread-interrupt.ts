/** Owner interrupts at the thread: which submits cut the running tools at once. */
import type { SubmitOptions } from "@wolfpack/engine/turn";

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

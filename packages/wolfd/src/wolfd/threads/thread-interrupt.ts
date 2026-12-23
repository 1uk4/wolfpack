/** Owner interrupts at the thread: which submits cut the running tools at once. */
import type { SubmitOptions } from "@wolfpack/engine/turn";

/** An owner's own Steer (not a handoff, subagent brief or resubmit) cuts the running tools and delivers at once. */
export function ownerSteer(whenBusy: string, opts: { origin?: string; resubmit?: unknown }): Pick<SubmitOptions, "interrupt"> {
  return whenBusy === "steer" && opts.origin === "owner" && !opts.resubmit ? { interrupt: true } : {};
}

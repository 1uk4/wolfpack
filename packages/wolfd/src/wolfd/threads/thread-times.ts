import type { AnyThreadSummary, ThreadEvent } from "@wolfpack/protocol";
import { STALL_ERROR_PREFIX } from "./stall-watchdog.js";

type Fields = Pick<AnyThreadSummary, "turnStartedAt" | "compactingSince" | "erroredAt">;

/** Memory only: a restart forgets them. */
export class ThreadTimes {
  private compactingSince: string | undefined;
  private erroredAt: string | undefined;

  compacting(on: boolean): void {
    this.compactingSince = on ? new Date().toISOString() : undefined;
  }

  event(e: ThreadEvent): void {
    if (e.type === "turn-start") this.erroredAt = undefined;
    // A stall abort ends the turn as "aborted", like an owner stop: only its error message tells them apart.
    else if ((e.type === "turn-end" && e.reason === "error") || (e.type === "error" && e.message.startsWith(STALL_ERROR_PREFIX)))
      this.erroredAt = new Date().toISOString();
  }

  fields(turnStartedAt: string | null): Fields {
    return {
      ...(turnStartedAt ? { turnStartedAt } : {}),
      ...(this.compactingSince ? { compactingSince: this.compactingSince } : {}),
      ...(this.erroredAt ? { erroredAt: this.erroredAt } : {}),
    };
  }
}

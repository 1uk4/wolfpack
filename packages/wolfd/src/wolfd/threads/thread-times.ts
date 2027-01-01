import type { AnyThreadSummary, ThreadEvent } from "@wolfpack/protocol";
import { STALL_ERROR_PREFIX } from "./stall-watchdog.js";

type Fields = Pick<AnyThreadSummary, "turnStartedAt" | "compactingSince" | "erroredAt" | "quietSince">;

const QUIET_AFTER_MS = 10 * 60_000;

export class ThreadTimes {
  private compactingSince: string | undefined;
  private erroredAt: string | undefined;

  // The monotonic clock stands still while the machine sleeps, so waking up does not claim a long silence.
  private lastEvent = performance.now();

  compacting(on: boolean): void {
    this.compactingSince = on ? new Date().toISOString() : undefined;
  }

  event(e: ThreadEvent): void {
    this.lastEvent = performance.now();
    if (e.type === "turn-start") this.erroredAt = undefined;
    // A stall abort ends the turn as "aborted", like an owner stop: only its error message tells them apart.
    else if ((e.type === "turn-end" && e.reason === "error") || (e.type === "error" && e.message.startsWith(STALL_ERROR_PREFIX)))
      this.erroredAt = new Date().toISOString();
  }

  fields(turnStartedAt: string | null): Fields {
    const quiet = turnStartedAt ? performance.now() - this.lastEvent : 0;
    return {
      ...(turnStartedAt ? { turnStartedAt } : {}),
      ...(quiet >= QUIET_AFTER_MS ? { quietSince: new Date(Date.now() - quiet).toISOString() } : {}),
      ...(this.compactingSince ? { compactingSince: this.compactingSince } : {}),
      ...(this.erroredAt ? { erroredAt: this.erroredAt } : {}),
    };
  }
}

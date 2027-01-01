import type { AnyThreadSummary, ThreadEvent } from "@wolfpack/protocol";
import { STALL_ERROR_PREFIX } from "./stall-watchdog.js";

type Fields = Pick<AnyThreadSummary, "turnStartedAt" | "compactingSince" | "erroredAt" | "quietSince">;

const QUIET_AFTER_MS = 10 * 60_000;

export class ThreadTimes {
  private compactingSince: string | undefined;
  private erroredAt: string | undefined;
  private stalledAt: string | undefined;

  // The monotonic clock stands still while the machine sleeps, so waking up does not claim a long silence.
  private lastEvent = performance.now();

  compacting(on: boolean): void {
    this.compactingSince = on ? new Date().toISOString() : undefined;
  }

  event(e: ThreadEvent): void {
    this.lastEvent = performance.now();
    if (e.type === "turn-start") this.newTurn();
    // A stall is an error only if the turn then ends uncleanly: its abort reads "aborted", like an owner stop.
    else if (e.type === "error" && e.message.startsWith(STALL_ERROR_PREFIX)) this.stalledAt = new Date().toISOString();
    else if (e.type === "turn-end") {
      if (e.reason === "error" || (this.stalledAt && e.reason !== "complete")) this.erroredAt = this.stalledAt ?? new Date().toISOString();
      this.stalledAt = undefined;
    }
  }

  newTurn(): void {
    this.lastEvent = performance.now();
    this.erroredAt = undefined;
    this.stalledAt = undefined;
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

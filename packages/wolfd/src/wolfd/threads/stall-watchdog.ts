import type { ThreadEventDraft } from "@wolfpack/engine/turn";
import { reportLongTools } from "../long-tools.js";
import type { ThreadHost } from "./thread-host.js";

/**
 * Default silence (ms) before a running turn counts as stalled. Deliberately above the bridge's own 90 s idle timeout:
 * the bridge kills a silent round (including a long non-streamed fallback) at 90 s and pi-durable retries it, so this
 * watchdog only needs to fire when the bridge itself is wedged. The retry's events (model-error record, new
 * generation / run start) are engine events and count as activity, so an error + retry at ~90 s does not trip it.
 */
const DEFAULT_STALL_TIMEOUT_MS = 120_000;
/** Start of the error message the stall watchdog emits before it aborts a turn; the subagent manager matches on it. */
export const STALL_ERROR_PREFIX = "Turn stalled";

export interface StallView {
  readonly threadId: string;
  readonly host: ThreadHost;
  running(): { turnId: string } | null;
  lastActivity(): number;
  toolsInFlight(): ReadonlySet<string>;
  toolStarts(): ReadonlyMap<string, { name: string; at: number }>;
  longToolReported(): Map<string, number>;
  queuedNote(): string;
  emit(draft: ThreadEventDraft): void;
  abort(): Promise<void>;
}

export class StallWatchdog {
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private readonly v: StallView) {}

  private limit(): number {
    return this.v.host.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS;
  }

  arm(delay = this.limit()): void {
    clearTimeout(this.timer);
    if (this.limit() <= 0 || this.v.host.closing()) return;
    this.timer = setTimeout(() => this.check(), Math.max(delay, 1));
    this.timer.unref?.();
  }

  disarm(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private check(): void {
    const turn = this.v.running();
    if (!turn || this.v.host.closing()) return;
    const limit = this.limit();
    // A tool task running (a long bash command) is not silence from the model: check again later.
    const inFlight = this.v.toolsInFlight();
    if (inFlight.size > 0) {
      const running = [...this.v.toolStarts()].filter(([callId]) => inFlight.has(callId));
      reportLongTools(this.v.threadId, running, this.v.longToolReported(), (e) => this.v.host.emitWolf(e));
      return this.arm(limit);
    }
    const idle = Date.now() - this.v.lastActivity();
    if (idle < limit) return this.arm(limit - idle);
    this.v.emit({
      type: "error",
      turnId: turn.turnId,
      message: `${STALL_ERROR_PREFIX}: no activity for ${Math.round(idle / 1000)}s. Aborting it.${this.v.queuedNote()}`,
    });
    void this.v
      .abort()
      .catch((e) => this.v.host.onError(e))
      .finally(() => {
        if (this.v.running()?.turnId === turn.turnId) this.arm(limit);
      });
  }
}

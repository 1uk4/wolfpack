import type { SubmitOptions, ThreadEventDraft } from "@wolfpack/engine/turn";
import { IDLE_RESUME_TEXT } from "../children/child-text.js";
import { reportLongTools } from "../long-tools.js";
import type { ThreadHost } from "./thread-host.js";

/** Default silence (ms) before a turn counts as stalled: above the bridge's own 90 s idle kill and retry, so only a wedged bridge trips it. */
const DEFAULT_STALL_TIMEOUT_MS = 120_000;
const COMPACTION_TIMEOUT_MS = 600_000;
/** Start of the error message the stall watchdog emits before it aborts a turn; the subagent manager matches on it. */
export const STALL_ERROR_PREFIX = "Turn stalled";

export class OwnerStops {
  all = 0;
  inTurn = 0;
  turnId?: string;

  record(turnId?: string): void {
    this.all++;
    if (!turnId) return;
    this.inTurn++;
    this.turnId = turnId;
  }
}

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

export interface StallView {
  readonly threadId: string;
  readonly host: ThreadHost;
  running(): { turnId: string } | null;
  lastActivity(): number;
  toolsInFlight(): ReadonlySet<string>;
  toolStarts(): ReadonlyMap<string, { name: string; at: number }>;
  longToolReported(): Map<string, number>;
  queuedNote(): string;
  compacting(): boolean;
  readonly stops: OwnerStops;
  resume?(text: string, unless: () => boolean): Promise<{ disposition: string }>;
  holdQueued(): (resumed: boolean) => void;
  emit(draft: ThreadEventDraft): void;
  abort(): Promise<void>;
}

export class StallWatchdog {
  private timer?: ReturnType<typeof setTimeout>;

  private resumedTurn?: string;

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
    const allowed = this.v.compacting() ? Math.max(limit, COMPACTION_TIMEOUT_MS) : limit;
    if (idle < allowed) return this.arm(Math.min(limit, allowed - idle));
    const again = this.resumedTurn === turn.turnId;
    const resume = !again && this.v.stops.turnId !== turn.turnId && this.v.resume;
    const queued = this.v.queuedNote();
    let next = resume ? " It is resumed once if the abort ends in time." : "";
    if (again) next = ` It stalled again after being resumed, so it is not resumed again.${queued ? "" : " Send a message to carry on."}`;
    this.v.emit({
      type: "error",
      turnId: turn.turnId,
      message: `${STALL_ERROR_PREFIX}: no activity for ${Math.round(idle / 1000)}s. Aborting it.${next}${queued}`,
    });
    const release = resume ? this.v.holdQueued() : undefined;
    const seen = this.v.stops.all;
    const stopped = () => this.v.stops.all !== seen;
    let resumed = false;
    void this.v
      .abort()
      .then(async () => {
        if (!resume || stopped() || this.v.running() || this.v.host.closing()) return;
        resumed = (await resume(IDLE_RESUME_TEXT, stopped)).disposition === "started";
        if (resumed) this.resumedTurn = this.v.running()?.turnId;
      })
      .catch((e) => {
        this.v.host.onError(e);
        if (resume && !this.v.running())
          this.v.emit({
            type: "error",
            message: "Could not resume the stalled turn: send a message to carry on.",
          });
      })
      .finally(() => {
        release?.(resumed);
        if (this.v.running()?.turnId === turn.turnId) this.arm(limit);
      });
  }
}

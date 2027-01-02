/**
 * ThreadCompaction: the context chip's stats and the manual compaction of one thread, with the error of the last
 * compaction kept until the next one starts. ThreadRuntime owns one and delegates `contextStats` / `compact` to it.
 */
import type { ThreadContext } from "@wolfpack/protocol";
import type { EngineConversation } from "@wolfpack/engine/turn";

export class ThreadCompaction {
  /** Error of the last manual compaction, until the next one starts. */
  private compactError: string | undefined;

  constructor(
    private readonly conv: EngineConversation,
    private readonly threadId: string,
    /** Called once per change of "is the context compacting". */
    private readonly onCompacting: (compacting: boolean) => void,
  ) {}

  private manual = false;
  private auto = new Set<unknown>();
  private announced = false;

  setAuto(tasks: readonly { taskId?: unknown }[]): void {
    this.auto = new Set(tasks.map((t) => t.taskId));
    this.sync();
  }

  event(e: { type: string; taskId?: unknown; entry?: { kind?: string } }): void {
    // A reset empties the context with no compaction to announce: only the context ring needs a refresh.
    if (e.entry?.kind === "pi.reset") return this.onCompacting(this.announced);
    if (e.type === "compaction_start") this.auto.add(e.taskId);
    else if (e.type === "compaction_end") this.auto.delete(e.taskId);
    else return;
    this.sync();
  }

  get active(): boolean {
    return this.announced;
  }

  /** No compaction is tracked past close; announce the end if one was running. */
  reset(): void {
    this.manual = false;
    this.auto.clear();
    this.sync();
  }

  private sync(): void {
    const now = this.manual || this.auto.size > 0;
    if (now === this.announced) return;
    this.announced = now;
    this.onCompacting(now);
  }

  /** Context stats for the header chip (wire shape of GET .../context). `lastAt` becomes an ISO string. */
  async contextStats(): Promise<ThreadContext> {
    const s = await this.conv.contextStats();
    return {
      tokens: Math.round(s.tokens),
      ...(s.window ? { window: s.window } : {}),
      ...(s.startAt !== undefined ? { startAt: s.startAt } : {}),
      ...(s.waitAt !== undefined ? { waitAt: s.waitAt } : {}),
      ...(s.minStartAt !== undefined ? { minStartAt: s.minStartAt } : {}),
      ...(s.maxStartAt !== undefined ? { maxStartAt: s.maxStartAt } : {}),
      compactions: { count: s.compactions.count, ...(s.compactions.lastAt !== undefined ? { lastAt: new Date(s.compactions.lastAt).toISOString() } : {}) },
      compacting: s.compacting,
      ...(this.compactError ? { compactError: this.compactError } : {}),
    };
  }

  /**
   * Compact now. No busy check: pi-durable places the summary at the next boundary while a turn runs. Resolves once
   * admitted; `onDone` runs when the compaction has finished (the server announces thread-updated then).
   */
  async compact(instructions: string | undefined, onDone: (r: { status: "ok" | "failed"; error?: string }) => void): Promise<void> {
    const { done } = await this.conv.compact(instructions);
    this.compactError = undefined;
    let finished = false;
    const finish = (r: { status: "ok" | "failed"; error?: string }) => {
      finished = true;
      this.manual = false;
      this.sync();
      if (r.status === "failed") {
        this.compactError = r.error || "compaction failed";
        console.error(`[wolfd] compaction failed on ${this.threadId}: ${this.compactError}`);
      }
      try {
        onDone(r);
      } catch {
        /* announcing must not crash the process */
      }
    };
    if (!finished) {
      this.manual = true;
      this.sync();
    }
    void done.then(finish, (e) => finish({ status: "failed", error: e instanceof Error ? e.message : String(e) }));
  }
}

import type { DrainRequest, DrainStatus, DrainWait } from "@wolfpack/protocol";
import type { DrainGate } from "@wolfpack/engine/turn";
import type { ChildSet } from "../children/child-state.js";
import type { LoopThreads } from "../loops/loop-thread.js";
import type { ThreadRuntime } from "../threads/thread.js";

export interface WolfDrainDeps {
  name: string;
  gate: DrainGate;
  threads: Map<string, ThreadRuntime>;
  children: () => ChildSet | undefined;
  loops: () => LoopThreads;
  merging: () => string[];
}

export class WolfDrain {
  constructor(private readonly d: WolfDrainDeps) {
    d.gate.setExempt((conversationId) => {
      const thread = this.threadOf(conversationId);
      return !!thread && this.inLoopRun(thread.summary.id);
    });
  }

  get draining(): boolean {
    return this.d.gate.status().draining;
  }

  holdsStart(parentThreadId: string): boolean {
    const now = this.d.gate.status();
    return now.draining && now.hold === "all" && !this.inLoopRun(parentThreadId);
  }

  parked(threadId: string): boolean {
    const thread = this.d.threads.get(threadId);
    return !!thread && this.d.gate.parked(thread.conv.id);
  }

  start(request: DrainRequest): DrainStatus {
    this.d.gate.start(request);
    return this.status();
  }

  cancel(id?: string): DrainStatus {
    this.d.gate.cancel(id);
    return this.status();
  }

  status(): DrainStatus {
    const now = this.d.gate.status();
    if (!now.draining) return now;
    const waiting: DrainWait[] = [
      ...now.waiting.map((w) => ({ kind: w.kind, ...(w.kind === "model" ? {} : { what: w.what }), ...this.about(this.threadOf(w.conversationId)) })),
      ...this.d.loops().waiting(),
      ...[...this.d.threads.values()]
        .filter((t) => t.isChild && t.isRunning && this.inLoopRun(t.summary.id) && !this.d.loops().isRunning(this.rootOf(t.summary.id)))
        .map((t) => ({ kind: "loop" as const, ...this.about(t) })),
      ...this.d.merging().map((title) => ({ kind: "tool" as const, what: "merge", title, subagent: true as const })),
    ];
    const state = now.hold === "all" && waiting.length === 0 ? "drained" : Date.now() >= now.deadline ? "timed-out" : "waiting";
    return { draining: true, id: now.id, hold: now.hold, state, deadline: now.deadline, waiting, held: now.held };
  }

  private threadOf(conversationId: string): ThreadRuntime | undefined {
    return [...this.d.threads.values()].find((t) => t.conv.id === conversationId);
  }

  private about(t: ThreadRuntime | undefined): { title?: string; subagent?: true } {
    return t ? { title: t.summary.title, ...(t.isChild ? { subagent: true as const } : {}) } : {};
  }

  private rootOf(threadId: string): string {
    const summary = this.d.threads.get(threadId)?.summary;
    const parent = (summary && "parentThreadId" in summary ? summary.parentThreadId : undefined) ?? this.d.children()?.get(threadId)?.parentThreadId;
    return parent ? this.rootOf(parent) : threadId;
  }

  private inLoopRun(threadId: string): boolean {
    return this.rootOf(threadId).startsWith(`${this.d.name}/loop-`);
  }
}

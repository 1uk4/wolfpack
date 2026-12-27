/**
 * Turns wolfd's own wolf events (thread-status, thread-updated, card-pending, card-settled) and read-tool starts into
 * activity events for the hub. Observes only; it never changes what wolfd does and never throws.
 *
 *  - thread-status busy/idle  -> thread-active (heartbeat every ACTIVITY_HEARTBEAT_MS while busy) / thread-idle
 *  - thread-updated that changes a feature thread's closed (graduated, closed by the owner, removed, reopened) or archived
 *    state -> thread-idle
 *  - thread-updated boundWorkItem change -> bound / unbound
 *  - thread-updated of a subagent: first sight -> subagent-spawned, state done|failed|stopped -> subagent-finished
 *  - card-pending / card-settled -> needs-you / answered
 *  - work-item tool call -> work-touch (activity-work.ts), throttled like kb-read
 *  - thread_open ("Handed off") / thread_review digest finished -> work-handoff / work-reviewed on the feature
 *  - kb read -> kb-read (`read` tool on a kb-mirror entry path only; never bash)
 * Write, contribution and ship events are NOT emitted here: the hub derives them from its ledger.
 */
import type { ActivityActor } from "@wolfpack/protocol";
import { ActivityThrottle, kbTargetsOfTool } from "./activity-kb.js";
import { workEventOfToolEnd, workTargetsOfTool } from "./activity-work.js";
import { ACTIVITY_HEARTBEAT_MS, ACTIVITY_WOLF_BEAT_MS, type ActivityPublisher } from "./activity-publisher.js";
import { kb } from "../adapters/kb.js";
const { parseKbSearchHits } = kb();

/** The slice of a thread summary the tap needs. */
export interface TapThread {
  id: string;
  kind: string;
  title: string;
  boundWorkItem?: string;
  parentThreadId?: string;
  /** The work item a subagent serves (its brief's first work id, else its parent's bound item). */
  taskId?: string;
  state?: string;
  /** Set when the thread was removed (wolfd emits thread-updated with closed:true on removeThread). */
  closed?: boolean;
  /** Set on an archived feature thread. */
  archived?: boolean;
}

type Ev = { type: string; [k: string]: unknown };

export class ActivityTap {
  private beats = new Map<string, ReturnType<typeof setInterval>>();
  private bound = new Map<string, string | undefined>();
  /** Each feature thread's last seen `closed:archived`; kept after `forget`, so a repeat is not a change. */
  private listing = new Map<string, string>();
  private seenChild = new Set<string>();
  private finishedChild = new Set<string>();
  private throttle = new ActivityThrottle();
  private workThrottle = new ActivityThrottle();
  /** Short fixed step label per busy thread ("running" or "tool"); never text from the conversation. */
  private steps = new Map<string, string>();

  constructor(
    private readonly pub: Pick<ActivityPublisher, "emit">,
    private readonly lookup: (threadId: string) => TapThread | undefined,
    private readonly heartbeatMs = ACTIVITY_HEARTBEAT_MS,
    /** Messages queued at the thread's submit entry (accepted by the engine, not yet taken by a turn). */
    private readonly waitingOf: (threadId: string) => number = () => 0,
    /** The workspace a thread focuses (its parent's, for subagent events). */
    private readonly workspaceOf: (threadId: string) => string | undefined = () => undefined,
  ) {}

  private actor(t: TapThread | undefined, threadId: string): ActivityActor {
    if (t?.kind === "subagent") {
      return {
        kind: "subagent",
        threadId,
        subagent: t.title || threadId,
        ...(t.parentThreadId ? { parentThreadId: t.parentThreadId } : {}),
        ...(t.taskId ? { workItem: t.taskId } : {}),
        title: t.title,
      };
    }
    return { kind: "thread", threadId, ...(t ? { title: t.title } : {}) };
  }

  private threadKindOf(threadId: string): "home" | "feature" | "subagent" {
    const k = this.lookup(threadId)?.kind;
    return k === "subagent" ? "subagent" : k === "feature" ? "feature" : "home";
  }

  private active(threadId: string): void {
    const t = this.lookup(threadId);
    this.pub.emit({
      verb: "thread-active",
      actor: this.actor(t, threadId),
      ...(t?.boundWorkItem ? { target: { kind: "work-item" as const, id: t.boundWorkItem } } : {}),
    });
  }

  /** Feed every wolf event (as emitted by the server, before ids are stamped). */
  onWolfEvent(ev: Ev): void {
    try {
      switch (ev.type) {
        case "thread-status": {
          const id = String(ev.threadId);
          if (ev.status === "busy") {
            if (this.beats.has(id)) return;
            this.throttle.newTurn(id);
            this.steps.set(id, "running");
            this.workThrottle.newTurn(id);
            this.active(id);
            const h = setInterval(() => {
              try {
                if (!this.lookup(id)) return this.forget(id); // the thread is gone: no more heartbeats
                this.active(id);
              } catch {
                /* ignore */
              }
            }, this.heartbeatMs);
            h.unref?.();
            this.beats.set(id, h);
          } else {
            const h = this.beats.get(id);
            if (!h) return; // never went active: nothing to end
            clearInterval(h);
            this.beats.delete(id);
            this.steps.delete(id);
            this.pub.emit({ verb: "thread-idle", actor: this.actor(this.lookup(id), id) });
          }
          return;
        }
        case "thread-updated":
          return this.threadUpdated(ev.thread as TapThread);
        case "card-pending": {
          const c = ev.card as { threadId: string };
          this.pub.emit({ verb: "needs-you", actor: this.actor(this.lookup(c.threadId), c.threadId) });
          return;
        }
        case "card-settled": {
          const id = String(ev.threadId);
          this.pub.emit({ verb: "answered", actor: this.actor(this.lookup(id), id) });
          return;
        }
      }
    } catch {
      /* observation only */
    }
  }

  /** Drop everything remembered about a thread (removed or finished) and stop its heartbeat. */
  private forget(id: string): void {
    const h = this.beats.get(id);
    if (h) clearInterval(h);
    this.beats.delete(id);
    this.bound.delete(id);
    this.steps.delete(id);
    this.seenChild.delete(id);
    this.finishedChild.delete(id);
    this.throttle.forget(id);
    this.workThrottle.forget(id);
  }

  private static listingOf(t: TapThread): string {
    return `${!!t.closed}:${!!t.archived}`;
  }

  /** A thread restored at start-up: remember its state without reporting it, so only a later change is one. */
  restored(t: TapThread): void {
    if (t.kind === "feature") this.listing.set(t.id, ActivityTap.listingOf(t));
  }

  /** The hub turns thread-idle into `thread.changed`, the one thing that makes consoles (on any machine) re-read the thread list. */
  private listingChanged(t: TapThread): void {
    if (t.kind !== "feature") return;
    const now = ActivityTap.listingOf(t);
    if (now === (this.listing.get(t.id) ?? "false:false")) return;
    this.listing.set(t.id, now);
    this.pub.emit({ verb: "thread-idle", actor: this.actor(t, t.id) });
  }

  private threadUpdated(t: TapThread | undefined): void {
    if (!t?.id) return;
    if (t.closed) this.forget(t.id);
    this.listingChanged(t);
    if (t.closed) return;
    // bound / unbound
    const prev = this.bound.has(t.id) ? this.bound.get(t.id) : undefined;
    const seen = this.bound.has(t.id);
    this.bound.set(t.id, t.boundWorkItem);
    if (seen || t.boundWorkItem) {
      if (t.boundWorkItem && t.boundWorkItem !== prev) {
        this.pub.emit({ verb: "bound", actor: this.actor(t, t.id), target: { kind: "work-item", id: t.boundWorkItem } });
      } else if (!t.boundWorkItem && prev) {
        this.pub.emit({ verb: "unbound", actor: this.actor(t, t.id), target: { kind: "work-item", id: prev } });
      }
    }
    // subagents
    if (t.kind === "subagent" && t.parentThreadId) {
      const target = { kind: "thread" as const, id: t.parentThreadId };
      const wi = /^work-([^-]+)-/.exec(t.taskId ?? t.boundWorkItem ?? "");
      const ws = this.workspaceOf(t.parentThreadId);
      const dom = { ...(wi ? { domain: wi[1]! } : {}), ...(ws ? { workspace: ws } : {}) };
      if (!this.seenChild.has(t.id)) {
        this.seenChild.add(t.id);
        if (t.state === "done" || t.state === "failed" || t.state === "stopped") this.finishedChild.add(t.id); // restored finished child: no event
        else this.pub.emit({ verb: "subagent-spawned", actor: this.actor(t, t.id), target, ...dom });
      } else if ((t.state === "done" || t.state === "failed" || t.state === "stopped") && !this.finishedChild.has(t.id)) {
        this.finishedChild.add(t.id);
        this.pub.emit({ verb: "subagent-finished", actor: this.actor(t, t.id), target, ...dom });
      } else if (t.state === "running" || t.state === "queued") {
        if (this.finishedChild.delete(t.id)) this.pub.emit({ verb: "subagent-resumed", actor: this.actor(t, t.id), target, ...dom }); // resumed: its next finish counts again
      }
    }
  }

  /** A tool started in a thread: KB reads (see activity-kb.ts) become kb-read, throttled per thread. Args are never kept. */
  onToolStart(threadId: string, toolName: string, args: unknown): void {
    if (this.steps.has(threadId)) this.steps.set(threadId, "tool");
    try {
      for (const t of kbTargetsOfTool(toolName, args)) {
        if (!this.throttle.allow(threadId, t)) continue;
        const detail = {
          tool: toolName === "kb_map" ? ("map" as const) : toolName === "kb_search" ? ("search" as const) : ("read" as const),
          threadKind: this.threadKindOf(threadId),
        };
        this.pub.emit({ verb: "kb-read", actor: this.actor(this.lookup(threadId), threadId), target: t, ...(t.domain ? { domain: t.domain } : {}), detail });
      }
    } catch {
      /* ignore */
    }
    try {
      for (const t of workTargetsOfTool(toolName, args, this.lookup(threadId)?.boundWorkItem)) {
        if (!this.workThrottle.allow(threadId, t)) continue;
        this.pub.emit({ verb: "work-touch", actor: this.actor(this.lookup(threadId), threadId), target: t, ...(t.domain ? { domain: t.domain } : {}) });
      }
    } catch {
      /* ignore */
    }
  }

  /** A top-level tool finished: a hand-off or a review (activity-work.ts) becomes work-handoff / work-reviewed on the feature. Not throttled (rare, and each is its own event). */
  onToolEnd(threadId: string, toolName: string, args: unknown, resultText: string, isError: boolean): void {
    if (this.steps.has(threadId)) this.steps.set(threadId, "running");
    try {
      if (toolName === "kb_search" && !isError) {
        // ONE event per search, ids only (no target: the live map and feed skip it). The start event already counted the search itself.
        const hits = parseKbSearchHits(resultText).slice(0, 10);
        if (hits.length)
          this.pub.emit({
            verb: "kb-read",
            actor: this.actor(this.lookup(threadId), threadId),
            detail: { tool: "search", threadKind: this.threadKindOf(threadId), hits },
          });
        return;
      }
    } catch {
      /* ignore */
    }
    try {
      const ev = workEventOfToolEnd(toolName, args, resultText, isError);
      if (!ev) return;
      this.pub.emit({
        verb: ev.verb,
        actor: this.actor(this.lookup(threadId), threadId),
        target: ev.target,
        ...(ev.target.domain ? { domain: ev.target.domain } : {}),
      });
    } catch {
      /* ignore */
    }
  }

  /** Presence fields for each busy thread: waiting count, step label, bound work item id. Counts and ids only, no content. */
  presenceThreads(): { id: string; waiting: number; step: string; task?: string }[] {
    const out: { id: string; waiting: number; step: string; task?: string }[] = [];
    for (const [id, step] of this.steps) {
      try {
        const task = this.lookup(id)?.boundWorkItem;
        out.push({ id, waiting: Math.min(9999, Math.max(0, this.waitingOf(id))), step, ...(task ? { task } : {}) });
      } catch {
        /* skip */
      }
    }
    return out;
  }

  private wolfBeat: ReturnType<typeof setInterval> | undefined;
  private wolfName: string | undefined;

  /** Announce the wolf now and every ACTIVITY_WOLF_BEAT_MS, idle or busy (unref'd; emit never blocks). */
  startWolfBeat(wolf: string, periodMs = ACTIVITY_WOLF_BEAT_MS): void {
    if (this.wolfBeat) return;
    this.wolfName = wolf;
    const beat = () => this.pub.emit({ verb: "wolf-online", actor: { kind: "wolf", wolf } });
    try {
      beat();
    } catch {
      /* ignore */
    }
    this.wolfBeat = setInterval(() => {
      try {
        beat();
      } catch {
        /* ignore */
      }
    }, periodMs);
    this.wolfBeat.unref?.();
  }

  stop(): void {
    for (const h of this.beats.values()) clearInterval(h);
    this.beats.clear();
    if (this.wolfBeat) {
      clearInterval(this.wolfBeat);
      this.wolfBeat = undefined;
      try {
        this.pub.emit({ verb: "wolf-offline", actor: { kind: "wolf", wolf: this.wolfName! } });
      } catch {
        /* best effort */
      }
    }
  }
}

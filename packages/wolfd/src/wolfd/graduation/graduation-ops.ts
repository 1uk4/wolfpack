/**
 * Graduation and closing of feature threads: close reasons, the hub's approved requests, the once-only promote and the thread busy check.
 */
import { type ErrorCode } from "@wolfpack/protocol";
import { memoryActionsFor, registerThreadRunningCheck, unregisterThreadRunningCheck, type ThreadRunningCheck } from "../../memory/actions.js";
import { runningReasonFor } from "./graduation-busy.js";
import type { PromotedLedger } from "../ports/memory.js";
import { memory } from "../adapters/memory.js";
import { hub as hubPort } from "../adapters/hub.js";
import type { ApprovedRequest } from "../ports/hub.js";
import { FocusClassifier } from "../focus/classifier.js";
import type { FocusStore } from "../ports/focus-store.js";
import { workApiReader } from "../threads/task-notice.js";
import { HttpError } from "../http-error.js";
import { GraduationJobs } from "./graduation-jobs.js";
import { ThreadRuntime, type WolfEventDraft } from "../threads/thread.js";
import type { Children } from "../children/children.js";
import { loadThreads, saveThread } from "../threads/threads.js";
import type { WolfServerOptions } from "../lifecycle/options.js";
const { readFeatureClosed } = memory();

const RECHECK_FIRST_MS = 1_000;
const RECHECK_MAX_MS = 5 * 60_000;
const GRADUATED_MESSAGE = "This feature has graduated; its thread is read-only history. Start a new feature or use home.";
const ARCHIVED_MESSAGE = "This feature was archived; its thread is read-only history. Start a new feature or use home.";
/** The reason a thread the owner closed by hand carries (the console tells it from GRADUATED_MESSAGE by this text). */
export const CLOSED_BY_OWNER = "Closed by you";

export interface GraduationHostDeps {
  name: string;
  opts: WolfServerOptions;
  threads: Map<string, ThreadRuntime>;
  emit(draft: WolfEventDraft): void;
  subagents(): Children | undefined;
  /** The registry's close of a parent's children (their ids now closed). */
  closeChildrenOf(parentThreadId: string): string[];
  classifier(): FocusClassifier | undefined;
  focusStore: FocusStore;
  dropChangeSets(threadIds: string[]): void;
}

/** Closing and graduating feature threads: close reasons, the hub's approvals, the promote claim and the busy check. */
export class GraduationHost {
  /** Graduation jobs by `<wolf>:<work id>`: preview and confirm run in the background, a second start returns the running job. */
  readonly jobs = new GraduationJobs();
  private readonly closeChecks = new Map<string, number>();
  private promoted: PromotedLedger | undefined;
  private runningCheck: ThreadRunningCheck | undefined;
  private stopApprovalWatch: (() => void) | undefined;
  private readonly rechecks = new Set<ReturnType<typeof setTimeout>>();
  private stopped = false;

  constructor(private readonly d: GraduationHostDeps) {}

  forgetCloseCheck(threadId: string): void {
    this.closeChecks.delete(threadId);
  }

  /** Watch the hub's approvals and register the running check, once listening succeeds. */
  start(): void {
    this.startApprovalWatch();
    this.registerRunningCheck();
  }

  stop(): void {
    this.stopped = true;
    for (const timer of this.rechecks) clearTimeout(timer);
    this.rechecks.clear();
    this.stopApprovalWatch?.();
    if (this.d.opts.den && this.runningCheck) unregisterThreadRunningCheck(this.d.opts.den, this.runningCheck);
  }

  /**
   * Read-only history: a closed feature thread keeps its messages, refuses new ones. The one place every close path
   * uses: the first close pushes `thread-updated` (open views archive it at once) and closes its settled sub-agent
   * threads (running ones close as they settle). `announce: false` (startup restore) stays silent. Returns the closed child ids.
   */
  markClosed(t: ThreadRuntime, reason: string, announce = true): string[] {
    const wasOpen = !t.summary.closed;
    t.summary = { ...t.summary, closed: true, closedReason: reason };
    const den = this.d.opts.den;
    const saved = den ? loadThreads(den).find((s) => s.id === t.summary.id) : undefined;
    if (den && saved && saved.closedReason !== reason) saveThread(den, { ...saved, closedReason: reason }, (e) => this.d.opts.onError?.(e));
    if (wasOpen && t.summary.kind === "loop") t.retireRun();
    if (!announce) return [];
    // A thread already closed (wasOpen false) still re-closes its children, idempotently, and returns their ids.
    if (wasOpen) this.d.emit({ type: "thread-updated", thread: t.threadSummary() });
    if (wasOpen)
      void this.d
        .classifier()
        ?.drop(t.summary.id)
        .catch(() => undefined); // a card pending on a closed thread can no longer be answered: release its stamp hold
    if (wasOpen && den)
      void memoryActionsFor(den)
        ?.flushThread?.(t.summary.id)
        .catch(() => undefined); // observe what is left
    if (wasOpen)
      this.d.emit({ type: "thread.closed", data: { threadId: t.summary.id, reason, ...(t.summary.boundWorkItem ? { itemId: t.summary.boundWorkItem } : {}) } });
    const children = this.d.closeChildrenOf(t.summary.id);
    if (wasOpen) this.d.dropChangeSets([t.summary.id, ...children]);
    return children;
  }

  /** Why a feature thread is closed: the graduation marker the unbind leaves, or the feature's stage in the Work API. Undefined when open or unknown. */
  async closedReasonOf(workItemId: string, threadId: string): Promise<string | undefined> {
    return (await this.checkClosed(workItemId, threadId)).reason;
  }

  /** closedReasonOf, telling an open feature from one the Work API could not be asked about (`unanswered`). */
  async checkClosed(workItemId: string, threadId: string): Promise<{ reason?: string; unanswered?: boolean }> {
    const den = this.d.opts.den;
    if (den) {
      const m = readFeatureClosed(den, threadId);
      if (m?.workId === workItemId) return { reason: GRADUATED_MESSAGE };
    }
    const r = await memory().fetchWorkItem(workItemId, this.d.opts.work ?? {});
    if (r.kind === "ok" && (r.item.archived || r.item.graduated)) return { reason: GRADUATED_MESSAGE };
    return { unanswered: r.kind === "error" };
  }

  /** Ask again about a thread restored while the hub did not answer, backing off, until it does: nothing else would close it. */
  recheckLater(threadId: string, delayMs = RECHECK_FIRST_MS): void {
    if (this.stopped) return;
    const timer = setTimeout(() => {
      this.rechecks.delete(timer);
      void (async () => {
        const t = this.d.threads.get(threadId);
        if (!t || t.summary.closed) return;
        const c = await this.checkClosed(t.summary.boundWorkItem ?? "", threadId);
        if (this.stopped) return;
        if (c.reason) this.markClosed(t, c.reason);
        else if (c.unanswered) this.recheckLater(threadId, Math.min(delayMs * 2, RECHECK_MAX_MS));
      })().catch((e) => this.d.opts.onError?.(e));
    }, delayMs);
    timer.unref();
    this.rechecks.add(timer);
  }

  /** Close the feature threads of these work items (a graduation happened). Returns the thread ids closed. */
  closeFeatureThreads(workItemIds: string[], reason = GRADUATED_MESSAGE): string[] {
    const closed: string[] = [];
    for (const t of this.d.threads.values()) {
      if (t.summary.kind === "feature" && t.summary.boundWorkItem && workItemIds.includes(t.summary.boundWorkItem)) {
        try {
          const children = this.markClosed(t, reason);
          closed.push(t.summary.id, ...children);
        } catch (e) {
          this.d.opts.onError?.(new Error(`thread ${t.summary.id} not closed: ${e instanceof Error ? e.message : String(e)}`));
        }
      }
    }
    return closed;
  }

  /** Why the feature thread bound to this work item is busy (a turn or live sub-agents), or undefined. The graduation wiring asks it too. */
  threadRunningReason(workItemId: string, exceptConversation?: number): string | undefined {
    const states = [...this.d.threads.values()]
      .filter((t) => t.summary.kind === "feature" && t.summary.boundWorkItem === workItemId)
      .map((t) => ({
        kind: t.summary.kind,
        boundWorkItem: t.summary.boundWorkItem,
        conversationId: String(t.conv.id),
        running: t.isRunning,
        liveChildren: (this.d.subagents()?.children(t.summary.id) ?? [])
          .filter((c) => c.state === "queued" || c.state === "running" || c.state === "waiting")
          .map((c) => c.title),
      }));
    return runningReasonFor(workItemId, states, exceptConversation);
  }

  registerRunningCheck(): void {
    if (!this.d.opts.den || this.runningCheck) return;
    this.runningCheck = (id, except) => this.threadRunningReason(id, except);
    registerThreadRunningCheck(this.d.opts.den, this.runningCheck);
  }

  startApprovalWatch(): void {
    const target = this.d.opts.hubEvents;
    if (!target || this.stopApprovalWatch) return;
    this.stopApprovalWatch = hubPort().watchApprovals(
      target,
      (r) => this.onApprovedRequest(r),
      (l) => this.d.opts.onError?.(new Error(l)),
      {
        ...(this.d.opts.onInstructionsChanged ? { onInstructionsChanged: this.d.opts.onInstructionsChanged } : {}),
        ...(this.d.opts.onPackSkillsChanged ? { onPackSkillsChanged: this.d.opts.onPackSkillsChanged } : {}),
        ...(this.d.opts.onHubResync ? { onResync: this.d.opts.onHubResync } : {}),
        ...(this.d.opts.onHubAlive ? { onAlive: this.d.opts.onHubAlive } : {}),
      },
    );
  }

  /**
   * The hub graduated or archived an item on owner approval: close its threads. Only graduation tells memory.
   * Reassign requests leave threads alone.
   */
  async onApprovedRequest(r: ApprovedRequest): Promise<void> {
    if (r.kind !== "graduate" && r.kind !== "archive") return;
    // A direct archive (no request: the typed work.archived frame) says so; approved requests keep the graduation text.
    const reason = r.kind === "archive" && !r.requestId ? ARCHIVED_MESSAGE : GRADUATED_MESSAGE;
    const archived = await this.closeApproved(r.itemId, r.domain, reason);
    if (r.kind !== "graduate") return;
    try {
      await this.promoteOnce(r.itemId, archived);
    } catch (e) {
      this.d.opts.onError?.(e);
    }
  }

  /**
   * The hub's deferred `graduation.promote` command: the same close as the live event, then the promote. The close runs
   * even when the item was promoted before, as the live event may never have reached this wolf.
   */
  async onGraduationCommand(itemId: string): Promise<"started" | "already"> {
    const archived = await this.closeApproved(itemId, undefined, GRADUATED_MESSAGE);
    return this.promoteOnce(itemId, archived);
  }

  /**
   * What both routes do on an approval: close the item's feature thread (and those of its archived descendants) and unbind
   * every conversation bound to it, as confirmGraduation does. Idempotent. A failure is logged, never thrown, so the
   * promote still runs. Returns the archived descendants.
   */
  private async closeApproved(itemId: string, domainHint: string | undefined, reason: string): Promise<string[]> {
    const rec = await memory().fetchWorkItem(itemId, this.d.opts.work ?? {});
    const domain = domainHint ?? (rec.kind === "ok" ? rec.item.domain : undefined);
    const archived = await this.archivedDescendants(itemId, domain);
    if (this.d.opts.den) {
      const title = rec.kind === "ok" ? (rec.item.title ?? itemId) : itemId;
      try {
        this.d.focusStore.graduated({ id: itemId, title, archived: [itemId, ...archived] });
      } catch (e) {
        this.d.opts.onError?.(e);
      }
    }
    try {
      this.closeFeatureThreads([itemId, ...archived], reason);
    } catch (e) {
      this.d.opts.onError?.(e);
    }
    return archived;
  }

  /** The archived descendants of an item (up to three levels), as the Work API lists them. A failed read gives what was found so far. */
  async archivedDescendants(itemId: string, domain: string | undefined): Promise<string[]> {
    const archived: string[] = [];
    if (!domain) return archived;
    const reader = workApiReader(this.d.opts.work ?? {});
    let level = [itemId];
    for (let depth = 0; depth < 3 && level.length; depth++) {
      const next: string[] = [];
      for (const id of level) {
        for (const k of await reader.children(domain, id).catch(() => []))
          if (k.archived && !archived.includes(k.id)) {
            archived.push(k.id);
            next.push(k.id);
          }
      }
      level = next;
    }
    return archived;
  }

  /**
   * Tell memory a graduation was approved, once per item, however it learned of it: the live event or the hub's deferred `graduation.promote` command
   * (F9d, decision 0088). The claim is persisted (memory/src/graduation/promoted.ts), so a replay, a redelivery or a restart never runs the promote pass twice.
   * A failure of the promote is logged, never thrown, and never touches the graduation.
   */
  private async promoteOnce(itemId: string, archived: string[]): Promise<"started" | "already"> {
    const den = this.d.opts.den;
    const hook = den ? memoryActionsFor(den)?.onGraduationApproved : undefined;
    // No den or no memory hook yet (a boot race): the promote has not run, so this is an error, not an answer. The hub keeps its marker and retries (decision 0088).
    if (!den || !hook) throw new HttpError("memory_unavailable", "this wolf's memory is not ready to promote yet");
    try {
      this.promoted ??= memory().createPromotedLedger(den);
      if (!(await this.promoted.claim(itemId))) return "already";
    } catch (e) {
      // The claim could not be saved: nothing ran, so keep the hub's marker rather than lose the promote.
      this.d.opts.onError?.(e);
      throw new HttpError("memory_unavailable", "could not record the promote claim");
    }
    // Fire and forget: a slow promote must not delay the close or the ack, and a failure is logged, never thrown.
    void Promise.resolve()
      .then(() => hook(itemId, archived))
      .catch((e) => this.d.opts.onError?.(e));
    return "started";
  }

  /** An error of a graduation step as the protocol code and message the job reports: the extension's refusals keep their code. */
  graduationFailure(e: unknown): { code: ErrorCode; message: string } {
    if (e instanceof HttpError) return { code: e.code, message: e.message };
    const code = (e as { name?: string; code?: string } | undefined)?.name === "GraduationError" ? (e as { code: string }).code : undefined;
    const message = e instanceof Error ? e.message : String(e);
    if (code === "not_ready") return { code: "not_ready", message };
    if (code === "preview_stale") return { code: "preview_stale", message };
    if (code === "thread_running") return { code: "thread_running", message };
    if (code === "unavailable") return { code: "memory_unavailable", message };
    return { code: "engine_error", message };
  }

  /** Refuse a send on a closed feature or loop thread (409 thread_closed); a still-open feature one is re-checked against the feature's stage at most every 10 s. */
  async assertOpen(t: ThreadRuntime): Promise<void> {
    if (t.runOver && !t.ownerRepliedAt) throw new HttpError("thread_closed", t.summary.closedReason ?? "this loop run is over");
    if (t.summary.kind !== "feature") return;
    if (!t.summary.closed && Date.now() - (this.closeChecks.get(t.summary.id) ?? 0) > 10_000) {
      this.closeChecks.set(t.summary.id, Date.now());
      const saved = this.d.opts.den ? loadThreads(this.d.opts.den).find((s) => s.id === t.summary.id) : undefined;
      const reason = await this.closedReasonOf(t.summary.boundWorkItem ?? "", t.summary.id);
      if (reason) this.markClosed(t, reason);
    }
    if (t.summary.closed) throw new HttpError("thread_closed", t.summary.closedReason ?? GRADUATED_MESSAGE);
  }
}

/**
 * The wolf's live threads: the registry map, thread creation, lookup and detaching, and where a thread works.
 */
import { named } from "../diagnostics.js";
import { type AnyThreadSummary, type ThreadWorkspace } from "@wolfpack/protocol";
import { type EngineConversation } from "@wolfpack/engine/turn";
import { chatBlockFor } from "./chat-block.js";
import { FocusClassifier } from "../focus/classifier.js";
import { pendingNotices, workApiReader } from "./task-notice.js";
import { HttpError } from "../http-error.js";
import { ActivityTap } from "../activity/activity-tap.js";
import { workspace } from "../adapters/workspace.js";
import type { GitInfo } from "../ports/workspace.js";
import { activeThreadsByCwd, parallelFolderNotice } from "../workspace/parallel-folder.js";
import { ThreadRuntime, type WolfEventDraft } from "./thread.js";
import { ChildLedger } from "../children/store/child-ledger.js";
import type { ChildStore } from "../children/store/child-store.js";
import { ChildSet } from "../children/child-state.js";
import type { SummaryEnv } from "../children/child-summary.js";
import { dormantSummary, summaryOf } from "../children/child-summary.js";
import { closeChildrenOf } from "../children/child-views.js";
import { ThreadChild } from "./thread-child.js";
import { migrateSubagents } from "../children/store/child-migrate.js";
import type { ChildRecord } from "../children/store/subagent-store.js";
import { childThreadStore } from "../children/store/child-threads-store.js";
import type { Children } from "../children/children.js";
import { markConversationThread } from "@wolfpack/engine/tools/fence.js";
import { usage } from "../adapters/usage.js";
import { loadThreadModel, loadThreads } from "./threads.js";
import { mergeTarget } from "./end-of-feature.js";
import type { WolfServerOptions } from "../lifecycle/options.js";
import type { FocusStore } from "../ports/focus-store.js";
import type { WorkspaceWiring } from "../workspace/workspace-wiring.js";

export interface ThreadRegistryDeps {
  name: string;
  opts: WolfServerOptions;
  threads: Map<string, ThreadRuntime>;
  homeId: string;
  settleMs: number;
  closing(): boolean;
  emit(draft: WolfEventDraft): void;
  tap: ActivityTap | undefined;
  subagents(): Children | undefined;
  classifier(): FocusClassifier | undefined;
  classifyAfterTurn(t: ThreadRuntime): Promise<void>;
  gitInfo: GitInfo;
  ws: WorkspaceWiring;
  focusStore: FocusStore;
}

/** Every thread this wolf serves, home first: creation, lookup, detaching, and where a thread works (cwd, git state). */
export class ThreadRegistry {
  private homeCreated = false;

  /** The one per-child ledger store (seq per child), shared by the sub-agent manager and the child threads. Undefined without a den. */
  readonly ledger: ChildLedger | undefined;
  /** The sub-agent records, kept as thread rows beside threads.json (child-threads.json). Undefined without a den. */
  readonly childStore: ChildStore | undefined;
  /** The one set of child records (loaded after the old subagents.json is migrated), shared by the manager and the child threads. */
  readonly childSet: ChildSet | undefined;
  readonly summaryEnv: SummaryEnv | undefined;

  constructor(private readonly d: ThreadRegistryDeps) {
    const onError = (e: unknown) => d.opts.onError?.(e);
    this.ledger = d.opts.den ? new ChildLedger(d.opts.den, onError) : undefined;
    if (d.opts.den) migrateSubagents(d.opts.den, onError);
    this.childStore = d.opts.den ? childThreadStore(d.opts.den) : undefined;
    this.childSet = this.childStore ? new ChildSet(this.childStore, onError) : undefined;
    this.summaryEnv = this.childSet ? { wolf: d.name, set: this.childSet, parentClosed: (id) => this.parentClosed(id) } : undefined;
  }

  /** The child's record (its worktree, cwd and parent), or undefined for a thread that is not a subagent. */
  recordOf(threadId: string): ChildRecord | undefined {
    return this.childSet?.get(threadId);
  }
  isChild(threadId: string): boolean {
    return this.childSet?.has(threadId) ?? false;
  }
  /** The child's summary built from its record. */
  summaryById(threadId: string): AnyThreadSummary | undefined {
    const r = this.recordOf(threadId);
    return r && this.summaryEnv ? summaryOf(this.summaryEnv, r) : undefined;
  }
  /** The reason a parent thread is closed: its live summary when attached, else the one stored in threads.json; undefined when open. */
  parentClosed(id: string): string | undefined {
    const live = this.d.threads.get(id)?.summary;
    if (live) return live.closed ? (live.closedReason ?? "Its feature has graduated.") : undefined;
    return this.d.opts.den ? loadThreads(this.d.opts.den).find((t) => t.id === id)?.closedReason : undefined;
  }

  /** Marks the home thread created; true when this call created it (201). */
  claimHomeCreated(): boolean {
    const was = this.homeCreated;
    this.homeCreated = true;
    return !was;
  }

  /** A store with history already has its home thread: createThread then answers 200, not 201. */
  setHomeCreated(v: boolean): void {
    this.homeCreated = v;
  }

  /** A finished model response of a conversation: the thread that owns it records the token use. */
  recordUsage(conversationId: string, tokens: number): void {
    [...this.d.threads.values()].find((t) => t.conv.id === conversationId)?.recordUsage(tokens);
  }

  /** Add a child's token use to its record (saved within seconds), then tell the clients. */
  private addTokens(childId: string, tokens: number): void {
    const rec = this.childSet?.get(childId);
    if (!rec || !this.summaryEnv) return;
    rec.tokens += tokens;
    this.childSet!.persistSoon();
    this.announceChild(rec);
  }

  private restored: readonly string[] = [];

  /** Call before the children are recovered: the list keeps this order, whenever each one gets its thread. */
  markRestored(): void {
    this.restored = [...this.d.threads.keys(), ...(this.childSet?.records.map((r) => r.id) ?? [])];
  }

  /** Every thread's summary, dormant children included. */
  summaries(): AnyThreadSummary[] {
    const records = new Map(this.childSet?.records.map((r) => [r.id, r]));
    return [...new Set([...this.restored, ...this.d.threads.keys()])].flatMap((id) => {
      const rec = this.childSet?.dormant.has(id) ? records.get(id) : undefined;
      if (rec) return [dormantSummary(this.summaryEnv!, rec)];
      const t = this.d.threads.get(id);
      return t ? [t.threadSummary()] : [];
    });
  }

  private announceChild(r: ChildRecord): void {
    if (this.childSet?.dormant.has(r.id)) return this.d.emit({ type: "thread-updated", thread: dormantSummary(this.summaryEnv!, r) });
    const th = this.d.threads.get(r.id);
    if (!th) return;
    th.summary = summaryOf(this.summaryEnv!, r);
    this.d.emit({ type: "thread-updated", thread: th.threadSummary() });
  }

  /** A parent was closed: announce its settled children as closed (nested ones after their parents); the ids now closed. */
  closeChildrenOf(parentThreadId: string): string[] {
    if (!this.childSet || !this.summaryEnv) return [];
    return closeChildrenOf(
      {
        set: this.childSet,
        env: this.summaryEnv,
        thread: (id) => this.d.threads.get(id),
        announce: (r) => this.announceChild(r),
      },
      parentThreadId,
    );
  }

  /** Stop the thread's sub-agents and drop it from the live registry. */
  detach(t: ThreadRuntime): void {
    this.closeChildrenOf(t.summary.id);
    t.supersedePending();
    void this.d
      .classifier()
      ?.drop(t.summary.id)
      .catch(() => undefined);
    this.d.threads.delete(t.summary.id);
  }

  get home(): ThreadRuntime {
    return this.d.threads.get(this.d.homeId)!;
  }

  makeThread(summary: AnyThreadSummary, conv: EngineConversation): ThreadRuntime {
    markConversationThread(conv.id, summary.id);
    // The memory extension finds a thread's focus from its engine conversation through this map (ADR 0036, 0039).
    if (this.d.opts.den && !summary.id.includes("/sub-")) {
      try {
        usage()
          .createConvThreadMap({ file: usage().convThreadsFile(this.d.opts.den) })
          .record(String(conv.id), summary.id);
      } catch (e) {
        this.d.opts.onError?.(e);
      }
    }
    const t = new ThreadRuntime(summary, conv, {
      name: this.d.name,
      den: this.d.opts.den,
      focus: this.d.focusStore,
      settleMs: this.d.settleMs,
      ...(this.d.opts.stallTimeoutMs !== undefined ? { stallTimeoutMs: this.d.opts.stallTimeoutMs } : {}),
      closing: () => this.d.closing(),
      emitWolf: (d) => this.d.emit(d),
      ...(this.d.tap
        ? {
            toolStarted: (id: string, name: string, args: unknown) => this.d.tap?.onToolStart(id, name, args),
            toolEnded: (id: string, name: string, args: unknown, text: string, isError: boolean) => this.d.tap?.onToolEnd(id, name, args, text, isError),
          }
        : {}),
      ancestorsOf: (id) => this.relatives(id, "up"),
      descendantsOf: (id) => this.relatives(id, "down"),
      ...(summary.kind === "subagent" && this.summaryEnv
        ? { child: new ThreadChild(summary.id, this.summaryEnv, this.ledger, (id, n) => this.addTokens(id, n)) }
        : {}),
      holdDeliveries: (id) => this.d.subagents()?.holdDeliveries(id),
      releaseDeliveries: (id) => this.d.subagents()?.releaseDeliveries(id),
      childOwner: {
        submit: (id, text, whenBusy, refs) => this.d.subagents()!.submitFromOwner(id, text, whenBusy, refs),
        abort: (id) => this.d.subagents()!.abortFromOwner(id),
        canResend: (id) => this.d.subagents()!.canResend(id),
        keep: (id, texts) => this.d.subagents()!.keepPending(id, texts),
      },
      onError: (e) => this.d.opts.onError?.(e),
      ...(this.d.opts.beforeSubmit ? { beforeTurn: (id: string) => this.d.opts.beforeSubmit?.(id) } : {}),
      chatBlock: (tier) => chatBlockFor(this.d.opts, tier),
      applyTier: (c, tier) =>
        this.d.opts.conversations?.setTier
          ? this.d.opts.conversations.setTier(
              c,
              tier,
              this.d.opts.den && summary.kind !== "process" ? loadThreadModel(this.d.opts.den, summary.id, summary.kind === "home") : null,
            )
          : Promise.resolve(),
      ...(this.d.opts.den
        ? {
            taskNotice: (cid: string, deadlineMs?: number) =>
              named("task-notice", summary.id, () =>
                pendingNotices(this.d.opts.den as string, cid, this.d.opts.work?.endpoint ? workApiReader(this.d.opts.work) : undefined, deadlineMs),
              ),
          }
        : {}),
    });
    this.d.threads.set(summary.id, t);
    if (this.d.opts.onTurnEnd) {
      t.observe((ev) => {
        if (ev.type === "turn-end") this.d.opts.onTurnEnd?.(String(conv.id));
      });
    }
    if (this.d.classifier() && summary.kind !== "process" && !t.isChild) {
      t.observe((ev) => {
        if (ev.type === "turn-end") this.d.classifyAfterTurn(t).catch((e) => this.d.opts.onError?.(e));
      });
    }
    this.d.subagents()?.watchShips(t);
    return t;
  }

  /** Threads above (parent first) or below (children, then theirs) `id`, walked by `parentThreadId`; a cycle ends the walk. */
  relatives(id: string, dir: "up" | "down"): ThreadRuntime[] {
    const out: ThreadRuntime[] = [];
    const seen = new Set<string>([id]);
    if (dir === "up") {
      for (let p = this.d.threads.get(id)?.summary.parentThreadId; p && !seen.has(p); p = this.d.threads.get(p)?.summary.parentThreadId) {
        seen.add(p);
        const t = this.d.threads.get(p);
        if (t) out.push(t);
      }
      return out;
    }
    const queue = [id];
    while (queue.length) {
      const cur = queue.shift() as string;
      for (const t of this.d.threads.values()) {
        if (t.summary.parentThreadId !== cur || seen.has(t.summary.id)) continue;
        seen.add(t.summary.id);
        out.push(t);
        queue.push(t.summary.id);
      }
    }
    return out;
  }

  checkFeatureThread(id: string): ThreadRuntime {
    const t = this.checkThread(id);
    if (t.isChild || t.summary.kind !== "feature") throw new HttpError("invalid_request", `a ${t.summary.kind} thread cannot be closed or removed`);
    return t;
  }

  checkThread(id: string): ThreadRuntime {
    const t = this.d.threads.get(id);
    if (!t) throw new HttpError("not_found", `thread ${id}`);
    return t;
  }

  /** Where a thread works (its cwd) and the branch that cwd's branch was cut from. */
  async locate(t: Pick<ThreadRuntime, "summary">): Promise<{ dir: string; base?: string } | undefined> {
    if (t.summary.kind === "subagent") {
      const rec = this.recordOf(t.summary.id);
      if (!rec) return undefined;
      const parent = this.d.threads.get(rec.parentThreadId);
      // A worktree child was cut from its parent's branch; a child sharing the cwd has no base of its own.
      const base = rec.workspace && parent ? (await this.workspaceOf(parent))?.branch : undefined;
      return { dir: rec.workspace?.path ?? rec.cwd, ...(base ? { base } : {}) };
    }
    if (t.summary.kind === "feature") {
      const saved = this.d.opts.den ? loadThreads(this.d.opts.den).find((s) => s.id === t.summary.id) : undefined;
      if (saved?.workspace) {
        const base = saved.workspaceBase ?? (await this.d.gitInfo.mainBranch(saved.workspace.repo.mainDir));
        return { dir: saved.workspace.path, ...(base ? { base } : {}) };
      }
    }
    return this.d.opts.workspace ? { dir: this.d.opts.workspace } : undefined;
  }

  /** "Another thread (…) is working in this folder." when other threads are mid-turn in this thread's cwd, else "". */
  async parallelFolderNotice(t: ThreadRuntime): Promise<string> {
    const at = await Promise.all(
      [...this.d.threads.values()].map(async (o) => ({ id: o.summary.id, cwd: (await this.locate(o))?.dir ?? "", busy: o.status() === "busy" })),
    );
    const me = (await this.locate(t))?.dir;
    return me ? parallelFolderNotice(activeThreadsByCwd(at, t.summary.id, me)) : "";
  }

  async workspaceOf(t: Pick<ThreadRuntime, "summary">): Promise<ThreadWorkspace | undefined> {
    if (this.d.opts.capabilities?.status === false) return undefined;
    const at = await this.locate(t);
    return at ? this.d.gitInfo.workspaceOf(at.dir, at.base) : undefined;
  }

  async withWorkspace<S extends AnyThreadSummary>(summary: S): Promise<S> {
    const known = this.d.threads.has(summary.id) || this.childSet?.dormant.has(summary.id);
    const workspace = known ? await this.workspaceOf({ summary }).catch(() => undefined) : undefined;
    const base = workspace ? ({ ...summary, workspace } as S) : summary;
    const home = (summary as { kind?: string }).kind === "home";
    const key = `${summary.id}|${workspace?.path ?? ""}`;
    const workspaceName = this.d.ws.nameCache.resolve(
      key,
      this.d.ws.contexts(),
      {
        home,
        ...(workspace?.path ? { path: workspace.path } : {}),
        mainDir: () => (this.d.opts.den ? loadThreads(this.d.opts.den).find((x) => x.id === summary.id)?.workspace?.repo?.mainDir : undefined),
      },
      this.d.ws.defaultContext()?.name,
    );
    const named = workspaceName ? ({ ...base, workspaceName } as S) : base;
    if ((summary as { kind?: string }).kind !== "feature") return named;
    // The workspace already carries the branch the thread was cut from (origin/<ref> for a branch-base thread): no second read of the registry file.
    const target = mergeTarget({ workspaceBase: workspace?.base });
    return target ? ({ ...named, mergeTarget: target } as S) : named;
  }
}

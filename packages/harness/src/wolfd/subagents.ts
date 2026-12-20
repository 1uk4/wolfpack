/**
 * SubagentManager: the durable counterpart of the terminal pi's subagent extension, inside one wolfd.
 *
 * A subagent is a task-owned pi-durable conversation owned by the thread that spawned it (engine `createOwned`), served
 * as a thread of kind `subagent`. It starts fresh with its profile's system prompt and the brief, has the profile's tools
 * but never the spawn tools (depth 1), and returns its final answer to the parent as a steer message. Its questions
 * (ask questionnaires) go to the parent the same way; it then waits until the parent (or the operator) replies.
 *
 * State lives in `<den>/wolfd/child-threads.json` (the thread registry's child rows) and the child ledgers (subagent-store.ts); the conversation and its
 * history are the store's. After a restart `recover()` re-attaches every child, so a turn that was running goes on and
 * its result still reaches the parent; results not yet taken by a parent are redelivered.
 *
 * Isolation (ticket 7): a writer in a git cwd gets its own worktree and branch under the workspaces root; the first one
 * from a feature thread also creates `feat/<feature>` and moves the thread's cwd there (a conversation's cwd is its
 * agent state, set with `configure({ cwd })`; the engine's execution env reads it for every tool call). A writer left
 * in the shared checkout (isolation none) is refused while another writer holds it (WriterGuard). Outside git nothing
 * runs git at all.
 *
 * Concurrency: a child holds a slot from the moment it starts until it is done, failed or stopped. That includes
 * `waiting` (it asked its parent a question): it keeps its slot, because its conversation and warm claude process stay
 * loaded and the reply resumes it at once; releasing it would let a queued child take the slot and leave the answered
 * child queued behind it, parent waiting on both. Per-wolf cap (wolf.yaml `subagents.maxRunning`, default 3) is counted
 * in-process; the per-host cap (default 6) is a slot directory shared by every wolfd on the host (subagent-slots.ts).
 * A spawn past either cap is `queued` (persisted, FIFO, position in the summary) and starts when a slot frees; a resume
 * of a finished child needs a slot too and queues the same way. Home and feature threads never take one.
 * Limit: the claude bridge keeps an idle child process for its provider-wide idleTtlMs (10 min, ~200 MB) after a turn,
 * with no per-conversation release, so a done child's process can outlive its slot; the cap bounds RUNNING children,
 * not those lingering processes (lowering idleTtlMs would be provider-wide, home included).
 *
 * The class is a thin facade: the work lives in children/ (child-slots, -delivery, -isolation, -spawn, -start, -turns,
 * -merge, -recover, -views), all around one shared ChildCtx (children/child-ctx.ts).
 */
import type { LedgerEntry, SubmitAck, AnyThreadSummary } from "@wolfpack/protocol";
import type { WhenBusy } from "@wolfpack/engine/turn";
import { cwdMoveNote, formatElapsed } from "./subagent-text.js";
import { rewriteBrief } from "./subagent-brief.js";
import type { SubagentOptions, SubagentPort, ToolOutcome, SpawnParams } from "./subagent-types.js";
import type { ChildRecord } from "./subagent-store.js";
import type { ThreadRuntime } from "./thread.js";
import type { Workspace } from "@wolfpack/workspaces";
import type { ChildCtx } from "./children/child-ctx.js";
import { createCtx, persist } from "./children/child-make.js";
import { children, closeChildrenOf, closedById, isChild, ledgerOf, liveWorktrees, recordOf, summaryById, summaryOf } from "./children/child-views.js";
import { abandonInfo, mergeByName, watchShips } from "./children/child-merge.js";
import { ensureFeatureThreadWorkspace, undoFeatureThreadWorkspace } from "./children/child-isolation.js";
import { discard, list, message, spawn, stopByName } from "./children/child-spawn.js";
import { abortFromOwner, cancelIfStopped, send, start, submitFromOwner } from "./children/child-start.js";
import { addTokens, finishStopped, releaseParent, usage } from "./children/child-turns.js";
import { recover } from "./children/child-recover.js";

export class SubagentManager {
  private readonly ctx: ChildCtx;

  constructor(port: SubagentPort, opts: SubagentOptions) {
    this.ctx = createCtx(port, opts, { persist: () => this.persist(), send: (...a) => this.send(...a), discard: (rec) => this.discard(rec) });
  }

  // The state and entry points the integration tests reach through the manager (they cast to read them).
  get records(): ChildRecord[] {
    return this.ctx.records;
  }
  get port(): SubagentPort {
    return this.ctx.port;
  }
  get opts(): SubagentOptions {
    return this.ctx.opts;
  }
  get pool(): ChildCtx["pool"] {
    return this.ctx.pool;
  }
  persist(): void {
    persist(this.ctx);
  }
  discard(rec: ChildRecord): ReturnType<ChildCtx["discard"]> {
    return discard(this.ctx, rec);
  }
  start(rec: ChildRecord): Promise<void> {
    return start(this.ctx, rec);
  }
  send(...a: Parameters<typeof send> extends [unknown, ...infer R] ? R : never): ReturnType<typeof send> {
    return send(this.ctx, ...a);
  }
  finishStopped(rec: ChildRecord, by: "parent" | "owner"): void {
    finishStopped(this.ctx, rec, by);
  }
  cancelIfStopped(rec: ChildRecord, thread: ThreadRuntime): Promise<void> {
    return cancelIfStopped(this.ctx, rec, thread);
  }

  /** The caps in force (settings, read-only): children running at once for this wolf and across this host. */
  caps(): { perWolf: number; perHost: number } {
    return { perWolf: this.ctx.maxRunning, perHost: this.ctx.pool.hostMax };
  }

  close(): void {
    const ctx = this.ctx;
    ctx.closed = true;
    ctx.installs.abortAll();
    if (ctx.pollTimer) clearInterval(ctx.pollTimer);
    ctx.pollTimer = undefined;
    // A clean shutdown gives its slots back; recover() takes them again for the children that go on.
    for (const id of ctx.held) ctx.pool.release(id);
    ctx.held.clear();
    ctx.pool.close();
    for (const off of ctx.unobserve.values()) off();
    for (const off of ctx.parentWatch.values()) off();
    for (const off of ctx.shipWatch.values()) off();
    ctx.shipWatch.clear();
    ctx.retries.clear();
    ctx.unobserve.clear();
    ctx.parentWatch.clear();
  }

  // ------------------------------------------------------------ views

  children(parentThreadId: string): AnyThreadSummary[] {
    return children(this.ctx, parentThreadId);
  }

  /** The child's record (its worktree, cwd and parent), or undefined for a thread that is not a subagent. */
  recordOf(threadId: string): ChildRecord | undefined {
    return recordOf(this.ctx, threadId);
  }

  /** The children of a thread that are still live (queued, running or waiting), with the worktree each works in. */
  liveWorktrees(parentThreadId: string): { threadId: string; name: string; branch: string; path: string }[] {
    return liveWorktrees(this.ctx, parentThreadId);
  }

  ledgerOf(childThreadId: string): LedgerEntry[] | undefined {
    return ledgerOf(this.ctx, childThreadId);
  }

  isChild(threadId: string): boolean {
    return isChild(this.ctx, threadId);
  }

  /** The child's summary built from its record, or undefined for a thread that is not a subagent. */
  summaryById(threadId: string): AnyThreadSummary | undefined {
    return summaryById(this.ctx, threadId);
  }

  summaryOf(r: ChildRecord): AnyThreadSummary {
    return summaryOf(this.ctx, r);
  }

  closedById(id: string): { closed: true; closedReason: string } | undefined {
    return closedById(this.ctx, id);
  }

  closeChildrenOf(parentThreadId: string, seen: Set<string> = new Set()): string[] {
    return closeChildrenOf(this.ctx, parentThreadId, seen);
  }

  // ------------------------------------------------------------ tools

  /** `subagents_list`: the roster, then the calling thread's children. */
  list(callerConversationId: string): ToolOutcome {
    return list(this.ctx, callerConversationId);
  }

  /** `subagent`: spawn a child and return at once. */
  spawn(callerConversationId: string, params: SpawnParams, extra: { resolves?: string } = {}): Promise<ToolOutcome> {
    return spawn(this.ctx, callerConversationId, params, extra);
  }

  message(callerConversationId: string, name: string, message_: string): Promise<ToolOutcome> {
    return message(this.ctx, callerConversationId, name, message_);
  }

  stopByName(callerConversationId: string, name: string, abandon = false, confirmed = false): Promise<ToolOutcome> {
    return stopByName(this.ctx, callerConversationId, name, abandon, confirmed);
  }

  usage(conversationId: string, tokens: number): void {
    usage(this.ctx, conversationId, tokens);
  }

  addTokens(childId: string, tokens: number): void {
    addTokens(this.ctx, childId, tokens);
  }

  submitFromOwner(threadId: string, text: string, whenBusy: WhenBusy, refs: Parameters<ThreadRuntime["submit"]>[2]): Promise<SubmitAck> {
    return submitFromOwner(this.ctx, threadId, text, whenBusy, refs);
  }

  abortFromOwner(threadId: string): Promise<void> {
    return abortFromOwner(this.ctx, threadId);
  }

  /** Re-attach every persisted child (call after the feature threads, before the engine resumes). */
  recover(): Promise<void> {
    return recover(this.ctx);
  }

  watchShips(thread: ThreadRuntime): void {
    watchShips(this.ctx, thread);
  }

  releaseParent(parentThreadId: string): Promise<void> {
    return releaseParent(this.ctx, parentThreadId);
  }

  abandonInfo(callerConversationId: string, name: string): Promise<{ branch: string; unmerged: number | undefined; dirty: number | undefined; refusal?: string } | undefined> {
    return abandonInfo(this.ctx, callerConversationId, name);
  }

  mergeByName(callerConversationId: string, name: string, action: string, confirmed = false): Promise<ToolOutcome> {
    return mergeByName(this.ctx, callerConversationId, name, action, confirmed);
  }

  ensureFeatureThreadWorkspace(threadId: string, baseRef?: string): Promise<{ ws: Workspace; created: boolean } | undefined> {
    return ensureFeatureThreadWorkspace(this.ctx, threadId, baseRef);
  }

  undoFeatureThreadWorkspace(threadId: string, ws: Workspace): Promise<void> {
    return undoFeatureThreadWorkspace(this.ctx, threadId, ws);
  }
}

export { SPAWN_TOOLS } from "./subagent-plan.js";
export { rewriteBrief, cwdMoveNote, formatElapsed };
export type { SubagentOptions, SubagentPort, ToolOutcome, SpawnParams };

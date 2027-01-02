/**
 * Children: the thin supervisor over one ChildCtx. A sub-agent is a task-owned pi-durable conversation owned by the thread
 * that spawned it, served as a thread of kind `subagent` (see the modules around this one: child-slots, -delivery,
 * -isolation, -spawn, -start, -turns, -merge, -recover, -views). The supervisor holds no state of its own: everything is
 * on `ctx`, which is also the one seam the integration tests use to reach the port, options, slot pool and entry points.
 *
 * Construction order matters (see server.ts and lifecycle.ts): the registry owns the ChildSet and the one ChildLedger
 * and is built first; createChildren then reads them from the port; makeThread's watchShips thunk sees the result.
 */
import type { SubmitAck, AnyThreadSummary } from "@wolfpack/protocol";
import type { WhenBusy } from "@wolfpack/engine/turn";
import type { Workspace } from "@wolfpack/workspaces";
import type { SubagentOptions, SubagentPort, ToolOutcome, SpawnParams } from "./child-types.js";
import type { ThreadRuntime } from "../threads/thread.js";
import type { ChildCtx } from "./child-ctx.js";
import { createCtx, persist } from "./child-make.js";
import { children, closeChildrenOf, liveWorktrees } from "./child-views.js";
import { abandonInfo, mergeByName, watchShips } from "./isolation/child-merge.js";
import { ensureFeatureThreadWorkspace, undoFeatureThreadWorkspace } from "./isolation/child-isolation.js";
import { discard, list, message, spawn, stopByName } from "./child-spawn.js";
import { abortFromOwner, canResend, keepPending, openChild, send, submitFromOwner } from "./child-start.js";
import { releaseParent } from "./child-turns.js";
import { HttpError } from "../http-error.js";
import { holdDeliveries, releaseDeliveries } from "./child-delivery.js";
import { cutOff, recover, type CutOffChild } from "./child-recover.js";

export interface Children {
  /** The shared context: the test seam (port, opts, pool, persist, send, discard, ...). */
  readonly ctx: ChildCtx;
  caps(): { perWolf: number; perHost: number };
  close(): void;
  /** Resolves once every worktree operation and thread load already running has ended; call after close(). */
  settled(): Promise<void>;
  children(parentThreadId: string): AnyThreadSummary[];
  liveWorktrees(parentThreadId: string): { threadId: string; name: string; branch: string; path: string }[];
  closeChildrenOf(parentThreadId: string, seen?: Set<string>): string[];
  list(callerConversationId: string): ToolOutcome;
  spawn(callerConversationId: string, params: SpawnParams, extra?: { resolves?: string }): Promise<ToolOutcome>;
  message(callerConversationId: string, name: string, message_: string): Promise<ToolOutcome>;
  stopByName(callerConversationId: string, name: string, abandon?: boolean, confirmed?: boolean): Promise<ToolOutcome>;
  submitFromOwner(threadId: string, text: string, whenBusy: WhenBusy, refs: Parameters<ThreadRuntime["submit"]>[2]): Promise<SubmitAck>;
  abortFromOwner(threadId: string): Promise<void>;
  /** A thread was stopped, or got another turn: see Delivery.held. */
  holdDeliveries(parentThreadId: string): void;
  releaseDeliveries(parentThreadId: string): void;
  canResend(threadId: string): Promise<boolean>;
  keepPending(threadId: string, texts: readonly string[]): ReturnType<typeof keepPending>;
  /** Attach a settled child's thread before it is used; does nothing for any other id. */
  open(threadId: string): Promise<void>;
  /** Re-attach the persisted children (call after the feature threads, before the engine resumes). */
  recover(): Promise<void>;
  cutOff(parentThreadId: string): CutOffChild[];
  merging(): string[];
  watchShips(thread: ThreadRuntime): void;
  releaseParent(parentThreadId: string): Promise<void>;
  abandonInfo(
    callerConversationId: string,
    name: string,
  ): Promise<{ branch: string; unmerged: number | undefined; dirty: number | undefined; refusal?: string } | undefined>;
  mergeByName(callerConversationId: string, name: string, action: string, confirmed?: boolean): Promise<ToolOutcome>;
  ensureFeatureThreadWorkspace(threadId: string, baseRef?: string): Promise<{ ws: Workspace; created: boolean } | undefined>;
  undoFeatureThreadWorkspace(threadId: string, ws: Workspace): Promise<void>;
}

export type { SubagentOptions, SubagentPort };

export function createChildren(port: SubagentPort, opts: SubagentOptions): Children {
  // The ctx calls persist, send and discard through itself, so what replaces them on the ctx (the tests do) sees every call.
  const ctx: ChildCtx = createCtx(port, opts, {
    persist: () => persist(ctx),
    send: (...a) => send(ctx, ...a),
    discard: (rec) => discard(ctx, rec),
  });
  return {
    ctx,
    caps: () => ({ perWolf: ctx.maxRunning, perHost: ctx.pool.hostMax }),
    close() {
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
    },
    settled: async () => {
      while (ctx.worktreeOps.size + ctx.opening.size > 0) await Promise.all([...ctx.worktreeOps.values(), ...ctx.opening.values()]);
    },
    children: (parent) => children(ctx, parent),
    liveWorktrees: (parent) => liveWorktrees(ctx, parent),
    closeChildrenOf: (parent, seen = new Set()) =>
      closeChildrenOf({ set: ctx.set, env: ctx.env, thread: (id) => ctx.port.thread(id), announce: (r) => ctx.announce(r) }, parent, seen),
    list: (caller) => list(ctx, caller),
    spawn: (caller, params, extra = {}) => spawn(ctx, caller, params, extra),
    message: (caller, name, text) => message(ctx, caller, name, text),
    stopByName: (caller, name, abandon = false, confirmed = false) => stopByName(ctx, caller, name, abandon, confirmed),
    submitFromOwner: (id, text, whenBusy, refs) => submitFromOwner(ctx, id, text, whenBusy, refs),
    abortFromOwner: (id) => abortFromOwner(ctx, id),
    holdDeliveries: (id) => holdDeliveries(ctx, id),
    releaseDeliveries: (id) => releaseDeliveries(ctx, id),
    canResend: (id) => canResend(ctx, id),
    keepPending: (id, texts) => keepPending(ctx, id, texts),
    open: async (id) => {
      await openChild(ctx, id);
      if (ctx.set.dormant.has(id)) throw new HttpError("engine_error", `thread ${id} could not be loaded: try again`);
    },
    recover: () => recover(ctx),
    cutOff: (parent) => cutOff(ctx, parent),
    merging: () => [...new Set([...ctx.worktreeOps.keys(), ...ctx.merging])].map((id) => ctx.records.find((r) => r.id === id)?.name ?? id),
    watchShips: (thread) => watchShips(ctx, thread),
    releaseParent: (id) => releaseParent(ctx, id),
    abandonInfo: (caller, name) => abandonInfo(ctx, caller, name),
    mergeByName: (caller, name, action, confirmed = false) => mergeByName(ctx, caller, name, action, confirmed),
    ensureFeatureThreadWorkspace: (id, baseRef) => ensureFeatureThreadWorkspace(ctx, id, baseRef),
    undoFeatureThreadWorkspace: (id, ws) => undoFeatureThreadWorkspace(ctx, id, ws),
  };
}

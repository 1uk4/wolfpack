export interface CutOffChild {
  threadId: string;
  conversationId: string;
}

/** Recover: after a restart, re-attach the children that can still do something; the settled rest stay dormant. */
import { markConversationThread } from "@wolfpack/engine/tools/fence.js";
import { closedOf } from "./child-summary.js";
import { threadNeeds } from "./child-needed.js";
import { type ChildCtx } from "./child-ctx.js";
import { attach, beginStarting, deliverBrief, endStarting, ensureInstall, secure, submitWhenInstalled } from "./child-start.js";
import { endTurn, releaseOwnerOf } from "./child-turns.js";
import { mergeIfShipped } from "./isolation/child-merge.js";
import { flush, watchParent } from "./child-delivery.js";
import { delivered, hold, pendingOf, pump, setPending } from "./child-slots.js";

export function cutOff(ctx: ChildCtx, parentThreadId: string): CutOffChild[] {
  const conversations = ctx.set.byParent(parentThreadId).flatMap((rec) => {
    rec.outbox = [];
    if (rec.state === "running" || rec.state === "queued" || rec.state === "waiting" || rec.resuming) {
      rec.state = "stopped";
      rec.finishedAt = new Date().toISOString();
      delete rec.resuming;
      delete rec.step;
      delete rec.queuedSeq;
      setPending(
        rec,
        pendingOf(rec).filter((m) => m.owner),
      );
    }
    return [{ threadId: rec.id, conversationId: rec.conversationId }, ...cutOff(ctx, rec.id)];
  });
  ctx.persist();
  return conversations;
}

/** Re-attach the persisted children (call after the feature threads, before the engine resumes). */
export async function recover(ctx: ChildCtx): Promise<void> {
  // The previous wolfd of this wolf is gone (one per wolf): whatever slots it left are stale.
  ctx.pool.dropOwn();
  const needsThread = threadNeeds(ctx.port.den, ctx.records);
  for (const rec of [...ctx.records]) {
    try {
      const conv = await ctx.opts.getConversation(rec.conversationId);
      if (!conv) {
        ctx.port.onError(new Error(`subagent ${rec.id}: conversation ${rec.conversationId} is gone`));
        continue;
      }
      if (!needsThread(rec)) {
        secure(ctx, rec, conv);
        markConversationThread(conv.id, rec.id);
        ctx.set.dormant.set(rec.id, { conv, closed: "closed" in closedOf(ctx.env, rec) });
        watchParent(ctx, rec.parentThreadId);
        continue;
      }
      // Writers that were active hold their working dir again (the guard is in memory).
      if (rec.guardDir && (rec.state === "running" || rec.state === "queued" || rec.state === "waiting" || rec.resuming))
        ctx.guard.acquire(rec.guardDir, rec.id);
      const thread = await attach(ctx, rec, conv);
      // Children that were running or waiting still hold their slot (even past a cap that has since been lowered).
      if (rec.state === "running" || rec.state === "waiting") await hold(ctx, rec);
      if (rec.ownerTaskId && (rec.state === "done" || rec.state === "failed" || rec.state === "stopped") && !rec.resuming) void releaseOwnerOf(ctx, rec);
      if (rec.resuming) {
        // A resume was submitted: did it land before the crash?
        const landed = thread.messageCount() > rec.resuming.at;
        if (landed) delivered(rec, pendingOf(rec).slice(0, rec.resuming.took ?? 0));
        if (!landed) {
          delete rec.resuming; // no: the previous answer was already handled, nothing to redo (a queued resume stays queued)
          ctx.persist();
        } else if (thread.isRunning) {
          await hold(ctx, rec);
          rec.state = "running";
          delete rec.finishedAt;
          delete rec.queuedSeq;
          ctx.persist();
        } else {
          await hold(ctx, rec);
          await endTurn(ctx, rec, thread, "complete"); // landed and finished: this is a NEW answer
        }
      } else if (rec.state === "running") {
        if (!thread.hadHistory) {
          // Crashed between creating the conversation and submitting the brief (maybe mid-install: run it again).
          const token = beginStarting(ctx, rec.id);
          ensureInstall(ctx, rec);
          if (ctx.installs.has(rec.id)) {
            void submitWhenInstalled(ctx, rec, token);
          } else {
            try {
              await deliverBrief(ctx, rec, conv); // (no install wanted: the plain, awaited submit; errors are "not attached")
            } finally {
              endStarting(ctx, rec.id, token);
            }
          }
        } else if (!thread.isRunning) {
          // The turn ended but wolfd went down before the result was recorded.
          await endTurn(ctx, rec, thread, "complete");
        }
      }
    } catch (e) {
      ctx.port.onError(new Error(`subagent ${rec.id} not attached: ${e instanceof Error ? e.message : String(e)}`));
    }
  }
  // Queued children (and queued resumes) start as slots allow.
  void pump(ctx);
  // A ship that happened while wolfd was down (or before the child finished): merge what is ready.
  for (const rec of ctx.records) if (rec.state === "done") void mergeIfShipped(ctx, rec).catch((e) => ctx.port.onError(e));
  for (const parentId of new Set(ctx.records.filter((r) => r.outbox.length > 0).map((r) => r.parentThreadId))) {
    watchParent(ctx, parentId); // (attaching a child registers it; here there may be none that attached)
    flush(ctx, parentId);
  }
}

/** Turns: a child's events and turn endings, settling, silent-turn retries and releases, usage. */
import { resolve } from "node:path";
import type { SubagentState, ThreadEvent } from "@wolfpack/protocol";
import { mainState } from "./isolation/child-git.js";
import { CAUSE_TEXT, IDLE_RESUME_TEXT, formatElapsed, stepOf, type SilenceCause } from "./child-text.js";
import { subAgentHead } from "@wolfpack/engine/notices/injected-text.js";
import type { ChildRecord } from "./store/subagent-store.js";
import { type ThreadRuntime } from "../threads/thread.js";
import { STALL_ERROR_PREFIX } from "../threads/stall-watchdog.js";
import { type ChildCtx } from "./child-ctx.js";
import { message } from "./child-spawn.js";
import { start, stop } from "./child-start.js";
import { cleanupFinished, mergeIfShipped, mergeRec } from "./isolation/child-merge.js";
import { flush, tell } from "./child-delivery.js";
import { pendingOf, pump, releaseSlot, setPending } from "./child-slots.js";

const IDLE_GRACE_MS = 200;

export function onChildEvent(ctx: ChildCtx, rec: ChildRecord, thread: ThreadRuntime, ev: ThreadEvent): void {
  if (ctx.closed) return;
  switch (ev.type) {
    case "turn-start":
      ctx.lastError.delete(rec.id); // an error from an earlier turn must not colour how this one ends
      if (rec.state !== "running") setState(ctx, rec, "running");
      return;
    case "tool-start":
      rec.step = stepOf(ev.name, ev.args);
      ctx.announce(rec);
      return;
    case "error":
      ctx.lastError.set(rec.id, ev.message);
      return;
    case "turn-end":
      if (rec.isolation === "worktree") void endTurn(ctx, rec, thread, ev.reason).then(() => retryRelease(ctx, rec));
      else {
        finishTurn(ctx, rec, thread, ev.reason);
        retryRelease(ctx, rec);
      }
      return;
    default:
      return;
  }
}

/**
 * A worktree child's turn ended: check the main checkout, then finish the turn. Turn ends of one child run one after
 * the other (a slow check never lets a later settle overtake an earlier one), and a failing check never stops the finish.
 */
export function endTurn(ctx: ChildCtx, rec: ChildRecord, thread: ThreadRuntime, reason: "complete" | "aborted" | "error"): Promise<void> {
  const prev = ctx.turnChain.get(rec.id) ?? Promise.resolve();
  const next = prev.then(async () => {
    try {
      await checkMain(ctx, rec);
    } catch (e) {
      ctx.port.onError(e);
    }
    try {
      finishTurn(ctx, rec, thread, reason);
    } catch (e) {
      ctx.port.onError(e);
    }
  });
  ctx.turnChain.set(rec.id, next);
  return next;
}

/** A child's turn ended: record how, and tell the parent. */
function finishTurn(ctx: ChildCtx, rec: ChildRecord, thread: ThreadRuntime, reason: "complete" | "aborted" | "error"): void {
  // Already stopped (start() cancelled a turn it had just begun): the stop was recorded, nothing more to do.
  if (rec.state === "stopped" && rec.stopping) {
    delete rec.stopping;
    ctx.persist();
    return;
  }
  // An owner steer cut a running tool: that abort was requested and the steer's own turn follows, so this one ends nothing.
  if (reason === "aborted" && thread.ownerInterrupting()) return;
  const name = rec.name;
  const followUp = `\n\nFollow up with subagent_message({ name: "${name}", message: "…" })`;
  const elapsed = formatElapsed(Math.max(0, Math.floor((Date.now() - Date.parse(rec.runStartedAt)) / 1000)));
  if (rec.stopping) {
    finishStopped(ctx, rec, rec.stopping);
    return;
  }
  if (reason === "aborted" && ctx.resultDelivered.has(rec.id)) {
    // A continuation after a delivered result (no new input from the parent or owner): the work is done, keep it so.
    const message = "an unrequested abort hit a run that continued after the result was delivered";
    ctx.log.append(rec.id, "system", "parent", "error", message);
    ctx.port.onError(new Error(`subagent ${rec.id}: ${message}`));
    const asked = thread.askedQuestion();
    if (asked === undefined) settle(ctx, rec, "done");
    else waitFor(ctx, rec, asked, elapsed);
    return;
  }
  // The bridge killed a silent round (its 90 s idle timeout), or the thread's stall watchdog (120 s of silence, thread.ts
  // DEFAULT_STALL_TIMEOUT_MS) aborted it, and the engine then ended the turn aborted: not a fault of the
  // child's work. Resume it once with a nudge; a second kill fails it with the real cause.
  const lastErr = ctx.lastError.get(rec.id) ?? "";
  const cause: SilenceCause | undefined =
    reason !== "aborted" ? undefined : lastErr.startsWith(STALL_ERROR_PREFIX) ? "stall" : /idle timeout/.test(lastErr) ? "idle" : undefined;
  const idleKilled = cause !== undefined;
  if (reason !== "aborted") ctx.lastError.delete(rec.id);
  if (reason === "complete") ctx.idleRetried.delete(rec.id);
  if (idleKilled) {
    ctx.lastError.delete(rec.id);
    const first = ctx.idleRetried.get(rec.id);
    if (first === undefined) {
      ctx.idleRetried.set(rec.id, cause);
      const message = `the turn was killed by ${CAUSE_TEXT[cause]} (no output from the model); resuming it once`;
      ctx.log.append(rec.id, "system", "parent", "error", message);
      console.error(`subagent ${rec.id} (${name}): ${message}`);
      void ctx.send(rec, IDLE_RESUME_TEXT, "parent", "steer").catch((e) => {
        ctx.port.onError(e);
        const why = e instanceof Error ? e.message : String(e);
        ctx.log.append(rec.id, "system", "parent", "error", `the resume failed: ${why} (after ${CAUSE_TEXT[cause]})`);
        settle(
          ctx,
          rec,
          "failed",
          `${subAgentHead(name, "failed")}${elapsed}: its turn was killed by ${CAUSE_TEXT[cause]} and resuming it failed (${why}).\n\nYou can resume the session with subagent_message.${followUp}`,
        );
      });
      return;
    }
    ctx.idleRetried.delete(rec.id);
    const both = first === cause ? `by ${CAUSE_TEXT[cause]} twice` : `twice: first by ${CAUSE_TEXT[first]}, then by ${CAUSE_TEXT[cause]}`;
    const message = `the turn was killed ${both}`;
    ctx.log.append(rec.id, "system", "parent", "error", message);
    ctx.port.onError(new Error(`subagent ${rec.id}: ${message}`));
    settle(
      ctx,
      rec,
      "failed",
      `${subAgentHead(name, "failed")}${elapsed}: its turn was killed ${both} (no output from the model).\n\nYou can resume the session with subagent_message.${followUp}`,
    );
    return;
  }
  if (reason === "aborted") {
    // Nobody asked for this stop (Stop button, subagent_stop, parent release): it is a fault, not an operator decision.
    const message = "the turn was aborted without a stop request";
    ctx.log.append(rec.id, "system", "parent", "error", message);
    ctx.port.onError(new Error(`subagent ${rec.id}: ${message}`));
    settle(
      ctx,
      rec,
      "failed",
      `${subAgentHead(name, "failed")}${elapsed}: its turn was aborted although nobody stopped it.\n\nYou can resume the session with subagent_message.${followUp}`,
    );
    return;
  }
  if (reason === "error") {
    const message = ctx.lastError.get(rec.id) ?? "the turn failed";
    ctx.lastError.delete(rec.id);
    ctx.log.append(rec.id, "child", "parent", "error", message);
    settle(
      ctx,
      rec,
      "failed",
      `${subAgentHead(name, "failed")}${elapsed} (provider/agent error — auto-retry exhausted).\n\nError: ${message}\n\n` +
        `The subagent did not produce a result. You can retry by spawning a new subagent or resume the session with subagent_message.${followUp}`,
    );
    return;
  }
  const question = thread.askedQuestion();
  if (question !== undefined) {
    waitFor(ctx, rec, question, elapsed);
    return;
  }
  const summary = thread.lastAssistantText() || "(no output)";
  ctx.log.append(rec.id, "child", "parent", "result", summary);
  ctx.resultDelivered.add(rec.id);
  settle(ctx, rec, "done", `${subAgentHead(name, "completed")}${elapsed}).\n\n${summary}${followUp}`);
  const resolved = rec.resolves ? ctx.records.find((r) => r.id === rec.resolves) : undefined;
  if (resolved) void mergeRec(ctx, resolved).catch((e) => ctx.port.onError(e));
  else void mergeIfShipped(ctx, rec).catch((e) => ctx.port.onError(e));
}

function waitFor(ctx: ChildCtx, rec: ChildRecord, question: string, elapsed: string): void {
  ctx.log.append(rec.id, "child", "parent", "question", question);
  settle(
    ctx,
    rec,
    "waiting",
    `${subAgentHead(rec.name, "asks")}${elapsed}):\n\n${question}\n\nReply with subagent_message({ name: "${rec.name}", message: "…" }) — the same name works whether it is still running or has since exited. It stays open until you reply.`,
  );
}

export function finishStopped(ctx: ChildCtx, rec: ChildRecord, by: "parent" | "owner"): void {
  delete rec.stopping;
  ctx.log.append(rec.id, by, "child", "stop", by === "owner" ? "stopped by the operator" : "stopped by the parent");
  // The parent that stopped it knows; one stopped from the console has to be told.
  settle(
    ctx,
    rec,
    "stopped",
    by === "owner"
      ? `${subAgentHead(rec.name, "stopped")}.\n\nFollow up with subagent_message({ name: "${rec.name}", message: "…" }) to resume it.`
      : undefined,
  );
}

/**
 * A turn is over: set the state and queue the message for the parent in ONE persist, so a crash can never leave a
 * finished child with nothing to deliver (or a delivery for a child still marked running).
 */
export function settle(ctx: ChildCtx, rec: ChildRecord, state: SubagentState, text?: string): void {
  ctx.idleRetried.delete(rec.id);
  ctx.lastError.delete(rec.id);
  delete rec.resuming;
  delete rec.step;
  // A warning about the main checkout waits (persisted) for the next delivery, so a restart or a stop does not lose it.
  if (rec.mainWarning && text !== undefined) {
    text = `${rec.mainWarning}

${text}`;
    delete rec.mainWarning;
  }
  if (text !== undefined) {
    ctx.outbox.add(rec, text);
  }
  setState(ctx, rec, state);
  if (state === "done" || state === "failed" || state === "stopped") {
    ctx.guard.releaseAll(rec.id);
    // Ending the owner task aborts whatever the conversation is running: it is released only once the engine is idle
    // with nothing pending (a steer consumed or queued as the turn ends starts another run that an abort would kill).
    releaseWhenIdle(ctx, rec);
    void cleanupFinished(ctx, rec).catch((e) => ctx.port.onError(e));
  }
  const target = rec.resolves && (state === "failed" || state === "stopped") ? ctx.records.find((r) => r.id === rec.resolves) : undefined;
  if (target?.workspace) {
    tell(
      ctx,
      rec,
      `Conflict worker "${rec.name}" ${state === "failed" ? "failed" : "was stopped"} before ${target.workspace.branch} was merged. Nothing was merged; the worktree ${target.workspace.path} is left as it is. Choose again with subagent_merge({ name: "${target.name}", action: "resolve" | "manual" | "abandon" }).`,
    );
  } else if (text !== undefined) flush(ctx, rec.parentThreadId);
}

/**
 * A worktree child's turn is over: did the main checkout change since the last look? If so the warning is kept on the
 * record for settle() to put in front of the result (it is not lost to a restart), with a ledger entry and onError.
 * Never reverts anything. The baseline moves on, so a resumed child is only blamed for what happens after.
 */
async function checkMain(ctx: ChildCtx, rec: ChildRecord): Promise<void> {
  const before = rec.mainWatch;
  if (!before) return;
  const now = await mainState(before.path);
  if (!now) return;
  const added = Math.max(0, now.count - before.count);
  if (now.head !== before.head || added > 0 || (now.count === before.count && now.hash !== before.hash)) {
    const warning = `WARNING: the main checkout ${before.path} changed while this child ran (HEAD ${before.head.slice(0, 9)} -> ${now.head.slice(0, 9)}; ${added} new uncommitted files). Its work may not be in its worktree.`;
    rec.mainWarning = rec.mainWarning ? `${rec.mainWarning}\n${warning}` : warning;
    ctx.log.append(rec.id, "system", "parent", "error", warning);
    ctx.port.onError(new Error(`subagent ${rec.id}: ${warning}`));
  }
  rec.mainWatch = now;
  ctx.persist();
}

/**
 * Owner-task lifecycle. The parked owner task exists so the store knows the conversation is a child (memory quiet, no
 * binding). It is made at spawn, so a queued child has one while it waits for a slot; it lives while the child is active (queued, running, waiting), and ends when the child reaches done, failed
 * or stopped: a conversation whose owner task is terminal still runs turns (a resume works), and keeps its ownership
 * record, so nothing is lost, while parked tasks stay bounded by the number of ACTIVE children. A spawn that never got
 * going releases it too (discard), and so does releaseParent.
 */
// Relies on pi-durable: a conversation whose owner task ended still runs turns (pinned by the 'pi-durable contract' test).
export function releaseOwnerOf(ctx: ChildCtx, rec: ChildRecord): Promise<void> {
  const pending = ctx.releasing.get(rec.id);
  if (pending) return pending;
  const taskId = rec.ownerTaskId;
  if (!taskId) return Promise.resolve();
  const p = (async () => {
    try {
      await ctx.opts.releaseOwner(taskId);
      rec.ownerTaskId = "";
      ctx.persist();
    } catch (e) {
      ctx.port.onError(e);
    }
  })().finally(() => ctx.releasing.delete(rec.id));
  ctx.releasing.set(rec.id, p);
  return p;
}

/** The child's conversation is at rest for good (until a resume): let the model provider drop its warm state. Never throws. */
async function releaseModelOf(ctx: ChildCtx, rec: ChildRecord): Promise<void> {
  try {
    await ctx.opts.releaseModel?.(rec.conversationId);
  } catch (e) {
    ctx.port.onError(e);
  }
}

function retryRelease(ctx: ChildCtx, rec: ChildRecord): void {
  if (ctx.releaseWaiting.has(rec.id) && (rec.state === "done" || rec.state === "failed" || rec.state === "stopped")) releaseWhenIdle(ctx, rec);
}

/** Release the owner task once the conversation has no active or pending run; otherwise the next turn end tries again. */
function releaseWhenIdle(ctx: ChildCtx, rec: ChildRecord): void {
  ctx.releaseWaiting.add(rec.id);
  const thread = ctx.port.thread(rec.id);
  const busy = () => !!thread && (thread.isRunning || thread.hasQueuedInput);
  if (busy()) return;
  // A queued run starts a moment after the turn that ends: look again before aborting anything.
  const t = setTimeout(() => {
    if (!ctx.releaseWaiting.has(rec.id)) return;
    if (rec.state !== "done" && rec.state !== "failed" && rec.state !== "stopped") return; // resumed meanwhile: its own end releases
    if (busy()) return; // the next turn end comes back here
    ctx.releaseWaiting.delete(rec.id);
    void releaseModelOf(ctx, rec);
    void releaseOwnerOf(ctx, rec);
  }, IDLE_GRACE_MS);
  t.unref?.();
}

/** A parent thread is going away: stop its active children and end all their owner tasks. */
export async function releaseParent(ctx: ChildCtx, parentThreadId: string): Promise<void> {
  for (const rec of ctx.records.filter((r) => r.parentThreadId === parentThreadId)) {
    if (rec.state === "running" || rec.state === "queued" || rec.state === "waiting") await stop(ctx, rec.id, "parent");
    await releaseModelOf(ctx, rec);
    await releaseOwnerOf(ctx, rec);
    ctx.guard.releaseAll(rec.id);
  }
}

export function setState(ctx: ChildCtx, rec: ChildRecord, state: SubagentState): void {
  rec.state = state;
  if (state === "done" || state === "failed" || state === "stopped") {
    rec.finishedAt = new Date().toISOString();
    delete rec.step;
    delete rec.queuedSeq;
    setPending(
      rec,
      pendingOf(rec).filter((m) => m.owner),
    ); // the owner's unread words wait for a resume
    releaseSlot(ctx, rec);
  } else if (state === "running") {
    delete rec.finishedAt;
    delete rec.queuedSeq;
  } else if (state === "queued") {
    delete rec.finishedAt;
    delete rec.step;
  }
  ctx.persist();
  ctx.announce(rec);
  // A slot may have freed, or the queue changed shape.
  if (state === "done" || state === "failed" || state === "stopped" || state === "queued") void pump(ctx);
}

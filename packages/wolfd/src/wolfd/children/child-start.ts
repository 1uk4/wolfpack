/** Start: a child's entry points (start, send, stop, owner submit/abort), its dependency install and its brief. */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { SubmitAck } from "@wolfpack/protocol";
import type { EngineConversation, WhenBusy } from "@wolfpack/engine/turn";
import { fenceRoot, markSubagentConversation } from "@wolfpack/engine/tools/fence.js";
import { HttpError } from "../http-error.js";
import { holderName, isActive } from "./store/child-records.js";
import { WORKTREE_HINT } from "./child-text.js";
import { childOffLimits } from "./isolation/child-paths.js";
import type { ToolOutcome } from "./child-types.js";
import { subAgentHead } from "@wolfpack/engine/notices/injected-text.js";
import type { ChildRecord } from "./store/subagent-store.js";
import { type ThreadRuntime } from "../threads/thread.js";
import { type InstallResult } from "@wolfpack/workspaces";
import { workspace } from "../adapters/workspace.js";
import { type ChildCtx, fail } from "./child-ctx.js";
import { summaryOf } from "./child-summary.js";
import { message } from "./child-spawn.js";
import { watchParent } from "./child-delivery.js";
import { finishStopped, onChildEvent, setState, settle } from "./child-turns.js";
import { featureWsOf } from "./isolation/child-merge.js";
import { recreateWorktree, withWorktreeLock } from "./isolation/child-cleanup.js";
import { admit, ownerTyped, pendingText, releaseSlot, startInput } from "./child-slots.js";
import { invokedSkills } from "../context/skill-command.js";
import { escapeSkillHeaders } from "@wolfpack/engine/notices/skill-block.js";
const { dependenciesLine, wantsInstall, isHomeChildBranch } = workspace();

/** The human operator typing into a child: answers (and supersedes) the child's open question. The parent agent's messages and wolfd's own prompts never do. */
const OPERATOR = { origin: "owner", viaManager: true } as const;
// The manager's reply to a relayed card counts as the owner's, but the owner did not type it: it invokes no /<skill>.
const MANAGER_REPLY = { ...OPERATOR, typed: [] } as const;
const PARENT_AGENT = { origin: "agent", viaManager: true } as const;
const SYSTEM = { origin: "system", viaManager: true } as const;

/** The operator types into a child (steers it if running, resumes it otherwise). */
export async function submitFromOwner(
  ctx: ChildCtx,
  threadId: string,
  text: string,
  whenBusy: WhenBusy,
  refs: Parameters<ThreadRuntime["submit"]>[2],
): Promise<SubmitAck> {
  const rec = ctx.records.find((r) => r.id === threadId);
  if (!rec) throw new HttpError("not_found", `thread ${threadId}`);
  return ctx.send(rec, text, "owner", whenBusy, refs);
}

/** The operator stops a child (the Stop control, or abort on its thread). */
export async function abortFromOwner(ctx: ChildCtx, threadId: string): Promise<void> {
  await stop(ctx, threadId, "owner");
}

/** Whether an abort's re-send may go into this child: only while it is still running (a finished one is not restarted). */
export async function canResend(ctx: ChildCtx, id: string): Promise<boolean> {
  await ctx.turnChain.get(id); // (a worktree child's turn end settles after its main-checkout check)
  const rec = ctx.records.find((r) => r.id === id);
  return rec?.state === "running" && !rec.stopping;
}

export async function send(
  ctx: ChildCtx,
  rec: ChildRecord,
  text: string,
  from: "parent" | "owner",
  whenBusy: WhenBusy,
  refs: Parameters<ThreadRuntime["submit"]>[2] = [],
): Promise<SubmitAck> {
  if (rec.isolation !== "worktree") return sendNow(ctx, rec, text, from, whenBusy, refs);
  // The intent tells a settle cleanup that is still deciding to leave the worktree alone; the lock then waits for one that
  // is already removing it, and recreates the worktree (once, however many sends are waiting).
  ctx.resumeIntent.set(rec.id, (ctx.resumeIntent.get(rec.id) ?? 0) + 1);
  try {
    await withWorktreeLock(ctx, rec.id, () => restoreWorktree(ctx, rec));
    return await sendNow(ctx, rec, text, from, whenBusy, refs);
  } finally {
    const n = (ctx.resumeIntent.get(rec.id) ?? 1) - 1;
    if (n > 0) ctx.resumeIntent.set(rec.id, n);
    else ctx.resumeIntent.delete(rec.id);
  }
}

/** A child whose clean worktree was removed at settle gets a fresh one from the parent tip; one whose parent feature is gone cannot. */
async function restoreWorktree(ctx: ChildCtx, rec: ChildRecord): Promise<void> {
  // A worktree folder that vanished (a manual prune, a deleted folder) counts like one removed at settle: same rules.
  if (rec.workspace && !existsSync(rec.workspace.path) && !rec.workspaceCleaned && !isActive(rec)) {
    rec.workspaceCleaned = rec.workspace;
    delete rec.workspace;
    ctx.persist();
  }
  const cleaned = rec.workspaceCleaned;
  if (rec.workspace || !cleaned) return;
  const feature = featureWsOf(ctx, { ...rec, workspace: cleaned });
  if (!feature && !isHomeChildBranch(cleaned.branch)) {
    delete rec.workspaceCleaned; // its feature was merged or abandoned: nothing to cut a new branch from
    ctx.persist();
    throw new HttpError("invalid_request", `"${rec.name}" cannot be resumed: its worktree was merged or abandoned. Spawn a new sub-agent.`);
  }
  const ws = await recreateWorktree(rec, feature?.branch).catch((e) => {
    throw new HttpError(
      "invalid_request",
      `"${rec.name}" cannot be resumed: its worktree could not be recreated (${e instanceof Error ? e.message : String(e)}).`,
    );
  });
  if (!ws) return;
  fenceRoot(ws.path, offLimitsOf(ctx, rec));
  ctx.persist();
  ensureInstall(ctx, rec);
}

async function sendNow(
  ctx: ChildCtx,
  rec: ChildRecord,
  text: string,
  from: "parent" | "owner",
  whenBusy: WhenBusy,
  refs: Parameters<ThreadRuntime["submit"]>[2],
): Promise<SubmitAck> {
  if (!ctx.port.thread(rec.id)?.isRunning || ctx.resultDelivered.has(rec.id)) ctx.resultDelivered.delete(rec.id); // new input from outside
  const thread = ctx.port.thread(rec.id);
  if (!thread) throw new HttpError("not_found", `thread ${rec.id}`);
  if (rec.resolves && !existsSync(rec.cwd))
    throw new HttpError(
      "invalid_request",
      `"${rec.name}" cannot be resumed: the worktree it worked in (${rec.cwd}) was merged or abandoned. Spawn a new sub-agent.`,
    );
  if (rec.isolation === "worktree" && !rec.workspace)
    throw new HttpError("invalid_request", `"${rec.name}" cannot be resumed: its worktree was merged or abandoned. Spawn a new sub-agent.`);
  const live = thread.isRunning;
  const waiting = from === "owner" ? { owner: text } : text;
  if (rec.state === "queued" || ctx.starting.has(rec.id)) {
    // Not briefed yet (waiting for a slot, for its dependency install, or for the brief submit to land): the message
    // waits in `pending` and goes in with the brief, or right after it if the input was already built.
    (rec.pending ??= []).push(waiting);
    ctx.persist();
    ctx.log.append(rec.id, from, "child", "steer", text);
    return { messageId: randomUUID(), disposition: "queued" };
  }
  if (live && whenBusy === "reject") throw new HttpError("busy", `thread ${rec.id} is busy`);
  // An owner release still in flight must finish first: its abort could otherwise kill the turn started below.
  await ctx.releasing.get(rec.id);
  if (!live && rec.guardDir) {
    // A resumed writer is a running writer again: it needs its working dir free.
    const held = ctx.guard.acquire(rec.guardDir, rec.id);
    if (!held.ok)
      throw new HttpError(
        "invalid_request",
        `cannot resume "${rec.name}": ${holderName(ctx.records, held.owner)} is working in ${rec.guardDir}. ${WORKTREE_HINT}`,
      );
  }
  if (!live && !ctx.held.has(rec.id)) {
    // A finished child needs a slot to run again; with none free the resume queues.
    const adm = await admit(ctx, rec.id);
    if (!adm.run) {
      rec.queuedSeq = adm.seq;
      rec.pending = [waiting];
      ctx.reserved.delete(rec.id);
      setState(ctx, rec, "queued");
      ctx.log.append(rec.id, from, "child", "resume", text);
      return { messageId: randomUUID(), disposition: "queued" };
    }
  }
  if (!live && rec.state !== "running" && !thread.hadHistory && thread.messageCount() === 0) {
    // Never got its brief (stopped during its install): the brief goes in now, behind a fresh install, with this message.
    (rec.pending ??= []).push(waiting);
    delete rec.mergeTried;
    rec.runStartedAt = new Date().toISOString();
    delete rec.step;
    const token = beginStarting(ctx, rec.id);
    setState(ctx, rec, "running");
    ctx.persist();
    ctx.announce(rec);
    ensureInstall(ctx, rec);
    ctx.log.append(rec.id, from, "child", "resume", text);
    void submitWhenInstalled(ctx, rec, token);
    return { messageId: randomUUID(), disposition: "queued" };
  }
  if (!live) {
    // Not `running` until the submit has landed; `resuming` (persisted first) lets recover() tell whether it did.
    rec.resuming = { at: thread.messageCount() };
    delete rec.mergeTried; // (new work to merge when it finishes)
    ctx.persist();
  }
  try {
    const ack = await thread.submit(text, whenBusy, refs, from === "owner" ? OPERATOR : thread.cards.pending().length > 0 ? MANAGER_REPLY : PARENT_AGENT);
    // (a child's cards are relayed to its manager, so while one is pending the manager's reply is the child's owner input)
    // If the turn already finished, settle() cleared `resuming` and set the final state: leave it.
    if (!live && rec.resuming) {
      // The new run's clock starts now. (The turn-start event may already have set running.)
      rec.runStartedAt = new Date().toISOString();
      delete rec.finishedAt;
      delete rec.step;
      rec.state = "running";
      ctx.persist();
      ctx.announce(rec);
    }
    ctx.log.append(rec.id, from, "child", live ? "steer" : "resume", text);
    return ack;
  } catch (e) {
    if (!live) {
      delete rec.resuming;
      if (rec.state === "done" || rec.state === "failed" || rec.state === "stopped") releaseSlot(ctx, rec);
      ctx.persist();
      if (rec.state === "done" || rec.state === "failed" || rec.state === "stopped") ctx.guard.releaseAll(rec.id);
    }
    throw e;
  }
}

export async function stop(ctx: ChildCtx, id: string, by: "parent" | "owner"): Promise<ToolOutcome> {
  const rec = ctx.records.find((r) => r.id === id);
  const thread = ctx.port.thread(id);
  if (!rec || !thread) return fail(`No subagent ${id}.`);
  if (rec.state === "done" || rec.state === "failed" || rec.state === "stopped") return { text: `Sub-agent "${rec.name}" is not running (${rec.state}).` };
  ctx.installs.abort(id);
  ctx.starting.delete(id);
  if (thread.isRunning) {
    rec.stopping = by;
    ctx.persist();
    await thread.abort();
    // The turn-end event normally settles the state; make sure it did.
    if (rec.stopping) finishStopped(ctx, rec, by);
  } else {
    finishStopped(ctx, rec, by);
  }
  return { text: `Sub-agent "${rec.name}" stopped. Message it with subagent_message to resume it.` };
}

/** The paths a worktree child may not touch: its repo's main checkout and the feature worktree it was cut from. */
function offLimitsOf(ctx: ChildCtx, rec: ChildRecord): string[] {
  const ws = rec.workspace;
  if (!ws) return [];
  const feature = featureWsOf(ctx, rec)?.path;
  return childOffLimits(ws, feature ? [feature] : []);
}

export async function attach(ctx: ChildCtx, rec: ChildRecord, conv: EngineConversation): Promise<ThreadRuntime> {
  markSubagentConversation(conv.id); // (its bash is held to the git/GitHub lockdown, also after a restart)
  if (rec.workspace) fenceRoot(rec.workspace.path, offLimitsOf(ctx, rec)); // (write and edit stay inside it, bash is checked; also after a restart)
  const thread = await ctx.port.attachChild(summaryOf(ctx.env, rec), conv);
  ctx.unobserve.set(
    rec.id,
    thread.observe((ev) => onChildEvent(ctx, rec, thread, ev)),
  );
  watchParent(ctx, rec.parentThreadId);
  return thread;
}

/** Start the child's dependency install (never throws); a failure is also reported to the parent through onError. */
export function startInstall(ctx: ChildCtx, rec: ChildRecord, path: string): void {
  ctx.installs.start(rec.id, path, (r) => {
    if (r.status === "failed" && r.cause !== "aborted") {
      ctx.port.onError(new Error(`subagent ${rec.id}: ${r.reason} (dependencies in ${path}${r.logPath ? `, log: ${r.logPath}` : ""})`));
    }
  });
}

/**
 * (Re)start the install of a writer's worktree that still needs one: it has a pnpm-lock.yaml and no node_modules,
 * and none is running. (A partial node_modules left by a failed or killed install counts as installed: it is not
 * retried, and the child was told about the failure in its brief.)
 */
export function ensureInstall(ctx: ChildCtx, rec: ChildRecord): void {
  const path = rec.workspace?.path;
  if (!path || !rec.guardDir || ctx.installs.has(rec.id)) return;
  if (!wantsInstall(path) || existsSync(join(path, "node_modules"))) return;
  startInstall(ctx, rec, path);
}

/**
 * Detached: wait for the child's install, then, if the child is still running, submit its brief behind one line
 * saying how the install went. A child that was stopped or dropped meanwhile gets nothing (so does a closing wolfd;
 * recover() resubmits the plain brief of a running child that never got one).
 */
export async function submitWhenInstalled(ctx: ChildCtx, rec: ChildRecord, token: symbol): Promise<void> {
  let thread: ThreadRuntime | undefined;
  try {
    const entry = ctx.installs.get(rec.id);
    const r: InstallResult = entry ? await entry.p : { status: "skipped", reason: "", ms: 0 };
    if (ctx.installs.get(rec.id) !== entry) return; // (stopped or dropped meanwhile)
    ctx.installs.delete(rec.id);
    if (ctx.closed || rec.state !== "running" || ctx.starting.get(rec.id) !== token) return;
    thread = ctx.port.thread(rec.id);
    if (!thread) {
      ctx.log.append(rec.id, "system", "parent", "error", "could not start: the child's thread is not attached");
      settle(ctx, rec, "failed", `${subAgentHead(rec.name, "couldNotStart")}its thread is not attached.`);
      return;
    }
    await deliverBrief(ctx, rec, thread.conv, r.status === "skipped" ? "" : `${dependenciesLine(r)}\n\n`);
  } catch (e) {
    if ((rec.state as string) === "stopped") return; // (stopped while submitting)
    const message = e instanceof Error ? e.message : String(e);
    ctx.log.append(rec.id, "child", "parent", "error", message);
    settle(ctx, rec, "failed", `${subAgentHead(rec.name, "couldNotStart")}${message}`);
    return;
  } finally {
    endStarting(ctx, rec.id, token);
  }
  await flushPending(ctx, rec, thread);
  await cancelIfStopped(ctx, rec, thread);
}

/**
 * Submit the brief with the messages that waited for it (and `line` before them). Only the pending items that went
 * into this input are cleared when it lands: anything pushed while it was in flight stays for flushPending().
 */
export async function deliverBrief(ctx: ChildCtx, rec: ChildRecord, conv: EngineConversation, line = ""): Promise<void> {
  const included = rec.pending?.length ?? 0;
  const waiting = (rec.pending ?? []).slice(0, included);
  // The owner's /<skill> goes in front of the whole input, where the view strips it; the brief and the parent's words never invoke.
  const input = invokedSkills(ctx.port.den, ownerTyped(waiting)) + escapeSkillHeaders(line + [rec.brief, ...waiting.map(pendingText)].join("\n\n"));
  await conv.submit({ input, whenBusy: "reject" });
  const rest = (rec.pending ?? []).slice(included);
  if (rest.length > 0) rec.pending = rest;
  else delete rec.pending;
  ctx.persist();
}

/** Deliver what was said to a child while its brief was going in, as the next message. */
export async function flushPending(ctx: ChildCtx, rec: ChildRecord, thread: ThreadRuntime): Promise<void> {
  if (rec.state !== "running" || !rec.pending?.length) return;
  const text = rec.pending.map(pendingText).join("\n\n");
  const typed = ownerTyped(rec.pending);
  delete rec.pending;
  ctx.persist();
  try {
    await thread.submit(text, "followUp", [], { ...SYSTEM, typed });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    ctx.log.append(rec.id, "child", "parent", "error", `message not delivered: ${message}`);
    ctx.port.onError(new Error(`subagent ${rec.id}: message not delivered: ${message}`));
  }
}

export function beginStarting(ctx: ChildCtx, id: string): symbol {
  const token = Symbol(id);
  ctx.starting.set(id, token);
  return token;
}

export function endStarting(ctx: ChildCtx, id: string, token: symbol): void {
  if (ctx.starting.get(id) === token) ctx.starting.delete(id);
}

/** A queued child got its slot: submit what it was waiting to do. */
export async function start(ctx: ChildCtx, rec: ChildRecord): Promise<void> {
  ctx.resultDelivered.delete(rec.id);
  const thread = ctx.port.thread(rec.id);
  if (!thread) {
    ctx.log.append(rec.id, "system", "parent", "error", "could not start: the child's thread is not attached");
    settle(ctx, rec, "failed", `${subAgentHead(rec.name, "couldNotStart")}its thread is not attached.`);
    return;
  }
  const resume = thread.hadHistory || thread.messageCount() > 0; // (hadHistory is the state at attach)
  const now = new Date().toISOString();
  try {
    if (resume) {
      // As in send(): the marker (persisted first) tells recover() whether the submit landed.
      rec.resuming = { at: thread.messageCount() };
      ctx.persist();
      await thread.submit(startInput(ctx, rec, true), "reject", [], { ...SYSTEM, typed: ownerTyped(rec.pending) });
      delete rec.pending;
      if (rec.resuming) {
        rec.runStartedAt = now;
        setState(ctx, rec, "running");
      }
      await cancelIfStopped(ctx, rec, thread);
    } else {
      // Running is recorded before the brief goes in (recover() resubmits a brief that never landed).
      const token = beginStarting(ctx, rec.id);
      rec.runStartedAt = now;
      setState(ctx, rec, "running");
      ensureInstall(ctx, rec);
      if (ctx.installs.has(rec.id)) {
        void submitWhenInstalled(ctx, rec, token); // (detached: the queue must not wait for an install)
        return;
      }
      try {
        await deliverBrief(ctx, rec, thread.conv);
      } finally {
        endStarting(ctx, rec.id, token);
      }
      await flushPending(ctx, rec, thread);
      await cancelIfStopped(ctx, rec, thread);
    }
  } catch (e) {
    delete rec.resuming;
    if (rec.state === "stopped") return; // stopped meanwhile: stays stopped
    const message = e instanceof Error ? e.message : String(e);
    ctx.log.append(rec.id, "child", "parent", "error", message);
    settle(ctx, rec, "failed", `${subAgentHead(rec.name, "couldNotStart")}${message}`);
  }
}

/** A stop that came while start() was submitting only marked the child: the turn it then started must not run on. */
export async function cancelIfStopped(ctx: ChildCtx, rec: ChildRecord, thread: ThreadRuntime): Promise<void> {
  if (rec.state !== "stopped" || !thread.isRunning) return;
  rec.stopping = "parent";
  await thread.abort().catch((e) => ctx.port.onError(e));
  if (rec.stopping) delete rec.stopping;
}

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
import { holdDeliveries, watchParent } from "./child-delivery.js";
import { finishStopped, onChildEvent, setState, settle } from "./child-turns.js";
import { featureWsOf } from "./isolation/child-merge.js";
import { recreateWorktree, withWorktreeLock } from "./isolation/child-cleanup.js";
import { admit, delivered, ownerTyped, pendingOf, releaseSlot, setPending, startInput } from "./child-slots.js";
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

/**
 * An ended child never read these messages of the owner's: they wait on its record for a resume. Not kept when the child
 * cannot be resumed (gone, or its worktree abandoned).
 */
export async function keepPending(ctx: ChildCtx, id: string, texts: readonly string[]): Promise<{ state: string; kept: boolean }> {
  await ctx.turnChain.get(id);
  const rec = ctx.records.find((r) => r.id === id);
  if (!rec) return { state: "gone", kept: false };
  const resumable = rec.isolation !== "worktree" || !!(rec.workspace ?? rec.workspaceCleaned);
  if (!resumable || texts.length === 0) return { state: rec.state, kept: false };
  const kept = texts.map((text) => ({ text, owner: true }));
  // A resume already waiting for its slot was sent after these.
  setPending(rec, rec.state === "queued" && !rec.resuming ? [...kept, ...pendingOf(rec)] : [...pendingOf(rec), ...kept]);
  ctx.persist();
  return { state: rec.state, kept: true };
}

export async function send(
  ctx: ChildCtx,
  rec: ChildRecord,
  text: string,
  from: "parent" | "owner",
  whenBusy: WhenBusy,
  refs: Parameters<ThreadRuntime["submit"]>[2] = [],
): Promise<SubmitAck> {
  const opening = openChild(ctx, rec.id);
  if (opening) await opening;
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
  if (rec.abandoned) throw new HttpError("invalid_request", `"${rec.name}" cannot be resumed: its worktree was abandoned. Spawn a new sub-agent.`);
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

/** The latest send to each child that was not running: the next one waits for it. */
const resumes = new WeakMap<ChildRecord, Promise<unknown>>();

/** How often the owner has stopped each child: a send that was waiting at the time must not restart it. */
const ownerStops = new WeakMap<ChildRecord, number>();

/** The owner stopped the child while this send waited: an owner's message is kept like other unread ones, and said so. */
async function holdBack(...[ctx, rec, text, from, , refs]: Parameters<typeof sendOne>): Promise<SubmitAck> {
  if (from !== "owner") throw new HttpError("invalid_request", `"${rec.name}" was stopped by the owner: the message was not sent.`);
  const { state, kept } = await keepPending(ctx, rec.id, [text]);
  ctx.port.thread(rec.id)?.sayUnread(state, kept, [text], !!refs?.length);
  return { messageId: randomUUID(), disposition: "queued" };
}

/**
 * Sends to a child that is not running go one at a time: the kept messages stay on the record (for a crash) until the
 * submit lands, so a second resume meanwhile would deliver them again.
 */
function sendNow(...args: Parameters<typeof sendOne>): Promise<SubmitAck> {
  const [ctx, rec] = args;
  if (ctx.port.thread(rec.id)?.isRunning) return sendOne(...args);
  const before = resumes.get(rec);
  const stops = ownerStops.get(rec);
  const sent = before ? before.then(() => (ownerStops.get(rec) === stops ? sendNow(...args) : holdBack(...args))) : sendOne(...args);
  if (!before) {
    const done: Promise<unknown> = sent.catch(() => {}).then(() => resumes.get(rec) === done && resumes.delete(rec));
    resumes.set(rec, done);
  }
  return sent;
}

async function sendOne(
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
  const waiting = { text, owner: from === "owner" };
  if (rec.state === "queued" || ctx.starting.has(rec.id)) {
    // Not briefed yet (waiting for a slot, for its dependency install, or for the brief submit to land): the message
    // waits in `pending` and goes in with the brief, or right after it if the input was already built.
    setPending(rec, [...pendingOf(rec), waiting]);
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
    const adm = await admit(ctx, rec.id, rec.parentThreadId);
    if (!adm.run) {
      rec.queuedSeq = adm.seq;
      setPending(rec, [...pendingOf(rec), waiting]);
      ctx.reserved.delete(rec.id);
      setState(ctx, rec, "queued");
      ctx.log.append(rec.id, from, "child", "resume", text);
      return { messageId: randomUUID(), disposition: "queued" };
    }
  }
  if (!live && rec.state !== "running" && !thread.hadHistory && thread.messageCount() === 0) {
    // Never got its brief (stopped during its install): the brief goes in now, behind a fresh install, with this message.
    setPending(rec, [...pendingOf(rec), waiting]);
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
  const kept = live ? [] : pendingOf(rec); // what the owner said that the child never read goes in first
  if (!live) {
    // Not `running` until the submit has landed; `resuming` (persisted first) lets recover() tell whether it did.
    rec.resuming = { at: thread.messageCount(), took: kept.length };
    delete rec.mergeTried; // (new work to merge when it finishes)
    ctx.persist();
  }
  try {
    const as = from === "owner" ? OPERATOR : thread.cards.pending().length > 0 ? MANAGER_REPLY : PARENT_AGENT;
    const typed = [...ownerTyped(kept), ...(from === "owner" ? [text] : [])];
    const input = [...kept.map((m) => m.text), text].join("\n\n");
    const ack = await thread.submit(input, whenBusy, refs, kept.length ? { ...as, typed } : as);
    delivered(rec, kept);
    if (kept.length) ctx.persist();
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
  const opening = openChild(ctx, id);
  if (opening) await opening;
  const rec = ctx.records.find((r) => r.id === id);
  const thread = ctx.port.thread(id);
  if (!rec || !thread) return fail(`No subagent ${id}.`);
  if (by === "owner") ownerStops.set(rec, (ownerStops.get(rec) ?? 0) + 1);
  if (rec.state === "done" || rec.state === "failed" || rec.state === "stopped") return { text: `Sub-agent "${rec.name}" is not running (${rec.state}).` };
  ctx.installs.abort(id);
  ctx.starting.delete(id);
  if (thread.isRunning) {
    rec.stopping = by;
    holdDeliveries(ctx, id); // (its own sub-agents' results must not start it again)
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

/** What must hold before a child's conversation can run anything: in place from recovery on, thread or no thread. */
export function secure(ctx: ChildCtx, rec: ChildRecord, conv: EngineConversation): void {
  markSubagentConversation(conv.id); // (its bash is held to the git/GitHub lockdown, also after a restart)
  if (rec.workspace) fenceRoot(rec.workspace.path, offLimitsOf(ctx, rec)); // (write and edit stay inside it, bash is checked; also after a restart)
}

/**
 * Give a dormant child its thread, once however many callers ask; undefined when it is not dormant or wolfd is closing.
 * A failed attach is reported and leaves it dormant, so the next use tries again.
 */
export function openChild(ctx: ChildCtx, id: string): Promise<void> | undefined {
  const dormant = ctx.set.dormant.get(id);
  const rec = dormant && ctx.set.get(id);
  if (!dormant || !rec || ctx.closed) return undefined;
  let opening = ctx.opening.get(id);
  if (!opening) {
    opening = attach(ctx, rec, dormant.conv)
      .then((thread) => {
        ctx.set.dormant.delete(id);
        thread.summary = summaryOf(ctx.env, rec);
      })
      .catch((e) => ctx.port.onError(new Error(`subagent ${id} not attached: ${e instanceof Error ? e.message : String(e)}`)))
      .finally(() => ctx.opening.delete(id));
    ctx.opening.set(id, opening);
  }
  return opening;
}

export async function attach(ctx: ChildCtx, rec: ChildRecord, conv: EngineConversation): Promise<ThreadRuntime> {
  secure(ctx, rec, conv);
  const thread = await ctx.port.attachChild(summaryOf(ctx.env, rec), conv);
  if (ctx.closed) return thread; // (closed while it loaded: wolfd closes the thread, and nothing may watch it)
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
  const waiting = pendingOf(rec);
  // The owner's /<skill> goes in front of the whole input, where the view strips it; the brief and the parent's words never invoke.
  const input = invokedSkills(ctx.port.den, ownerTyped(waiting)) + escapeSkillHeaders(line + [rec.brief, ...waiting.map((m) => m.text)].join("\n\n"));
  await conv.submit({ input, whenBusy: "reject" });
  delivered(rec, waiting);
  ctx.persist();
}

/** Deliver what was said to a child while its brief was going in, as the next message. */
export async function flushPending(ctx: ChildCtx, rec: ChildRecord, thread: ThreadRuntime): Promise<void> {
  if (rec.state !== "running" || !rec.pending?.length) return;
  const text = rec.pending.join("\n\n");
  const typed = ownerTyped(pendingOf(rec));
  setPending(rec, []);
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
      const waiting = pendingOf(rec);
      rec.resuming = { at: thread.messageCount(), took: waiting.length };
      ctx.persist();
      await thread.submit(startInput(ctx, rec, true), "reject", [], { ...SYSTEM, typed: ownerTyped(waiting) });
      delivered(rec, waiting);
      ctx.persist();
      if (rec.resuming) {
        rec.runStartedAt = now;
        setState(ctx, rec, "running");
      }
      await flushPending(ctx, rec, thread); // (said while the submit was in flight)
      await cancelIfStopped(ctx, rec, thread);
      // The turn ended before the submit returned: what the owner said meanwhile waits on the finished child.
      const left = rec.state === "done" || rec.state === "failed" || rec.state === "stopped" ? ownerTyped(pendingOf(rec)) : [];
      if (left.length) thread.sayUnread(rec.state, true, left);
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
  if (rec.stopping) {
    delete rec.stopping;
    ctx.persist();
  }
}

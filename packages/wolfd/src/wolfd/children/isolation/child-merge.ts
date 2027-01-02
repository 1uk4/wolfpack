/** Merge: a child's branch on ship (watchShips, mergeRec), abandon, and the merge tool. Keeps the closed-guards of #315. */
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { unfenceRoot } from "@wolfpack/engine/tools/fence.js";
import { activeResolver, byName, holderName, isActive } from "../store/child-records.js";
import { dirtyCount, unmergedCount } from "./child-git.js";
import { inspectFinishedWorktree, removeCleanWorktree, withWorktreeLock } from "./child-cleanup.js";
import type { ToolOutcome } from "../child-types.js";
import { conflictBrief, conflictText, copyText, dirtyText, goneText, homeText, manualText, mergedText, ShipEvents, usedYes } from "./subagent-merge.js";
import { subAgentHead } from "@wolfpack/engine/notices/injected-text.js";
import type { ChildRecord } from "../store/subagent-store.js";
import { type ThreadRuntime } from "../../threads/thread.js";
import { loadThreads } from "../../threads/threads.js";
import { type AbandonedCopy, type Workspace } from "@wolfpack/workspaces";
import { slugify } from "../child-text.js";
import { kb } from "../../adapters/kb.js";
import { workspace } from "../../adapters/workspace.js";
import { type ChildCtx, fail } from "../child-ctx.js";
import { setPending } from "../child-slots.js";
import { list, spawn } from "../child-spawn.js";
import { openChild, stop } from "../child-start.js";
import { tell } from "../child-delivery.js";
const { isCompleteStage } = kb();
const { abandonChild, gitOk, mergeChild, isHomeChildBranch } = workspace();

/** Watch a home or feature thread for ships (the server calls this for every such thread). */
export function watchShips(ctx: ChildCtx, thread: ThreadRuntime): void {
  if (ctx.shipWatch.has(thread.summary.id) || thread.summary.kind === "subagent") return;
  const ships = new ShipEvents();
  ctx.shipWatch.set(
    thread.summary.id,
    thread.observe((ev) => {
      const shipped = ships.seeShip(ev);
      if (!shipped || ctx.closed) return;
      void mergeShipped(ctx, shipped.id)
        .catch((e) => ctx.port.onError(e))
        .then(() => {
          const lastOf = shipped.lastOf;
          if (!lastOf) return;
          // The end-of-feature turn never runs while the ship's merge is unresolved (a conflict card or a conflict worker is
          // pending in the thread): it waits for the merge, or is dropped when the branch is abandoned.
          const open = ctx.records.filter((r) => r.taskId === shipped.id && r.workspace && featureWsOf(ctx, r));
          if (open.length > 0) {
            ctx.featureWait.set(lastOf, { thread, recs: new Set(open.map((r) => r.id)) });
            return;
          }
          return ctx.port.featureComplete?.(thread, lastOf);
        })
        .catch((e) => ctx.port.onError(e));
    }),
  );
}

/**
 * Hook point: wolfd watches every home and feature thread's events (see ShipEvents) for a task_done result that says
 * `Shipped: <id>`, so the memory extension needs no change. The ship may come from any thread of this wolf; every
 * worktree child serving that task is merged, and its own parent is told.
 */
async function mergeShipped(ctx: ChildCtx, taskId: string): Promise<void> {
  for (const rec of ctx.records.filter((r) => r.taskId === taskId && r.workspace)) {
    if (ctx.closed) return;
    await mergeRec(ctx, rec);
  }
}

/** A finished child whose task shipped before it finished (or while wolfd was down): merge it, once. */
export async function mergeIfShipped(ctx: ChildCtx, rec: ChildRecord, attempt = 0): Promise<void> {
  if (ctx.closed || !rec.workspace || !rec.taskId || rec.mergeTried || !ctx.opts.workStage || isActive(rec)) return;
  const stage = await ctx.opts.workStage(rec.taskId);
  if (ctx.closed) return; // wolfd stopped while the lookup was in flight: the next instance's recover merges
  if (stage && isCompleteStage(stage)) return void (await mergeRec(ctx, rec));
  // No answer (the hub was slow or down, e.g. at boot): ask again later while running, so a ship is not missed until the next restart.
  if (!stage && attempt < 8) retryStageLater(ctx, rec, attempt + 1);
}

function retryStageLater(ctx: ChildCtx, rec: ChildRecord, attempt: number): void {
  const key = `stage:${rec.id}`;
  if (ctx.closed || ctx.retries.has(key)) return;
  ctx.retries.after(
    key,
    Math.min(30_000, (ctx.opts.retryBaseMs ?? 500) * 2 ** (attempt - 1)),
    () => void mergeIfShipped(ctx, rec, attempt).catch((e) => ctx.port.onError(e)),
  );
}

/** Why `rec`'s worktree cannot be changed right now (a conflict worker holds it), or undefined. */
function heldBy(ctx: ChildCtx, rec: ChildRecord): string | undefined {
  const worker = activeResolver(ctx.records, rec);
  const holder = rec.workspace ? ctx.guard.holder(rec.workspace.path) : undefined;
  if (worker) return `the conflict worker "${worker.name}" is working in ${rec.workspace?.path}`;
  if (holder !== undefined && holder !== rec.id) return `${holderName(ctx.records, holder)} is working in ${rec.workspace?.path}`;
  return undefined;
}

/** The feature workspace a child merges into, or undefined for a home child (no feature branch). */
export function featureWsOf(ctx: ChildCtx, rec: ChildRecord): Workspace | undefined {
  if (rec.workspace && isHomeChildBranch(rec.workspace.branch)) return undefined;
  return loadThreads(ctx.port.den, (e) => ctx.port.onError(e)).find((t) => t.id === rec.parentThreadId)?.workspace;
}

/** A child's branch is merged (or abandoned): when it was the last one holding back an end-of-feature turn, run it (merged) or drop it with a visible line (abandoned). */
function childResolved(ctx: ChildCtx, rec: ChildRecord, merged: boolean): void {
  for (const [featureId, w] of [...ctx.featureWait]) {
    if (!w.recs.delete(rec.id) || w.recs.size > 0) continue;
    ctx.featureWait.delete(featureId);
    if (merged) void Promise.resolve(ctx.port.featureComplete?.(w.thread, featureId)).catch((e) => ctx.port.onError(e));
    else ctx.port.onError(new Error(`end-of-feature turn for ${featureId} dropped: the branch of "${rec.name}" was abandoned, not merged`));
  }
}

/** Merge a child's branch into its feature branch and clean up; conflicts, a dirty tree and home children are reported to the parent. */
export async function mergeRec(ctx: ChildCtx, rec: ChildRecord, notify = true): Promise<string> {
  const ws = rec.workspace;
  if (!ws) return `"${rec.name}" has no worktree to merge.`;
  if (ctx.closed) return `wolfd is stopping: "${rec.name}" is not merged now.`;
  if (ctx.merging.has(rec.id)) return `A merge of "${rec.name}" is already running.`;
  ctx.merging.add(rec.id);
  try {
    const say = (text: string): string => (notify && tell(ctx, rec, `${subAgentHead(rec.name, "merge")}${text}`), text);
    const feature = featureWsOf(ctx, rec);
    // (mergeTried is set only once an attempt has an outcome: a crash mid-merge is retried by recover)
    const tried = (): void => {
      rec.mergeTried = true;
      ctx.persist();
    };
    if (!feature) {
      tried();
      return say(homeText(rec, ws));
    }
    if (isActive(rec))
      return say(
        `Not merged yet: sub-agent "${rec.name}" is still ${rec.state}. Its branch is merged when it finishes (the task has shipped); or stop it and call subagent_merge({ name: "${rec.name}", action: "retry" }).`,
      );
    const held = heldBy(ctx, rec);
    if (held) return say(`Not merged: ${held}. When it finishes the branch is merged again.`);
    const problem = await readdir(ws.path).then(
      () => undefined,
      (e: NodeJS.ErrnoException) => (e.code === "ENOENT" ? ("is missing" as const) : ("can't be read" as const)),
    );
    if (problem) {
      tried();
      return say(goneText(rec, ws, problem));
    }
    let n = 0;
    let notes: string[] | undefined;
    try {
      n = Number(await gitOk(feature.path, ["rev-list", "--count", `${feature.branch}..${ws.branch}`]));
      const res = await mergeChild(
        ws,
        feature,
        {},
        { autosquash: ctx.opts.autosquash === true, ...(ctx.opts.mergeStyle ? { merge: ctx.opts.mergeStyle } : {}) },
      );
      if (!res.ok) {
        ctx.log.append(rec.id, "system", "parent", "error", `merge conflict: ${res.files.join(", ")}`);
        ctx.port.onError(new Error(`subagent ${rec.id} not merged: merge conflict: ${res.files.join(", ")}`));
        tried();
        return say(conflictText(rec, ws, feature, res.files, res.notes));
      }
      notes = res.notes;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      ctx.log.append(rec.id, "system", "parent", "error", `merge refused: ${msg}`);
      ctx.port.onError(new Error(`subagent ${rec.id} not merged: merge refused: ${msg}`));
      tried();
      return say(dirtyText(rec, ws, msg));
    }
    unfenceRoot(ws.path);
    delete rec.workspace;
    ctx.guard.releaseAll(rec.id);
    ctx.persist();
    ctx.log.append(rec.id, "system", "parent", "result", `merged ${ws.branch} into ${feature.branch}`);
    const text = say(mergedText(ws, feature, n, notes));
    childResolved(ctx, rec, true);
    return text;
  } finally {
    ctx.merging.delete(rec.id);
  }
}

/**
 * A child ended (done, failed or stopped): drop its own worktree and branch when that loses nothing; otherwise keep it and
 * log why. Runs under the child's worktree lock; a resume in flight, a live child or a holder found just before the
 * removal cancels it.
 */
export async function cleanupFinished(ctx: ChildCtx, rec: ChildRecord): Promise<void> {
  if (!rec.workspace || ctx.closed) return;
  const removed = await withWorktreeLock(ctx, rec.id, async (): Promise<boolean> => {
    const ws = rec.workspace;
    if (!ws || ctx.closed) return false;
    const busy = (): boolean =>
      isActive(rec) || ctx.starting.has(rec.id) || ctx.merging.has(rec.id) || (ctx.resumeIntent.get(rec.id) ?? 0) > 0 || heldBy(ctx, rec) !== undefined;
    const keep = (why: string): false => (ctx.log.append(rec.id, "system", "parent", "error", `worktree ${ws.path} kept: ${why}`), false);
    if (busy()) return false;
    const feature = featureWsOf(ctx, rec);
    if (!feature && !isHomeChildBranch(ws.branch)) return keep("its parent feature workspace is not known");
    const why = await inspectFinishedWorktree(rec, feature?.branch);
    if (why) return keep(why);
    if (busy()) return false; // (the child came back while git was read: nothing is removed)
    let warning: string | undefined;
    try {
      warning = await removeCleanWorktree(ws);
    } catch (e) {
      return keep(`removal refused: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
    }
    // The worktree is gone: hand over to workspaceCleaned whatever happened to the branch.
    ctx.installs.abortAt(ws.path);
    unfenceRoot(ws.path);
    rec.workspaceCleaned = ws;
    delete rec.workspace;
    ctx.guard.releaseAll(rec.id);
    ctx.persist();
    if (warning) ctx.port.onError(new Error(`subagent ${rec.id}: ${warning}`));
    ctx.log.append(rec.id, "system", "parent", "result", `removed the finished worktree ${ws.path}${warning ? ` (${warning})` : ` and branch ${ws.branch}`}`);
    return true;
  });
  // (outside the lock: the end-of-feature turn it may start must never wait on this child's worktree operations)
  if (removed) childResolved(ctx, rec, true);
}

/** What the tool's gate needs to know before an abandon: the branch and its unmerged commits (undefined count: could not be counted, so ask). Undefined when there is nothing to abandon. */
export async function abandonInfo(
  ctx: ChildCtx,
  callerConversationId: string,
  name: string,
): Promise<{ branch: string; unmerged: number | undefined; dirty: number | undefined; refusal?: string } | undefined> {
  const parent = ctx.port.threadOfConversation(callerConversationId);
  const rec = parent && name?.trim() ? byName(ctx.records, parent.summary.id, name.trim()) : undefined;
  const ws = rec && (rec.workspace ?? rec.workspaceCleaned);
  if (!ws) return undefined;
  const held = heldBy(ctx, { ...rec, workspace: ws });
  return {
    branch: ws.branch,
    ...(await atStake(ctx, { ...rec, workspace: ws })),
    ...(held ? { refusal: `Not abandoned: ${held}. Stop it first, or wait for it to finish.` } : {}),
  };
}

async function atStake(ctx: ChildCtx, rec: ChildRecord): Promise<{ unmerged: number | undefined; dirty: number | undefined }> {
  const ws = rec.workspace!;
  const branch = gitOk(ws.repo.mainDir, ["rev-parse", "-q", "--verify", `refs/heads/${ws.branch}`]);
  if (!existsSync(ws.path) && !(await branch.catch(() => ""))) return { unmerged: 0, dirty: 0 };
  return { unmerged: await unmergedCount(rec, featureWsOf(ctx, rec)?.branch), dirty: await dirtyCount(rec) };
}

/** Why an abandon must not go ahead (unconfirmed unmerged work, a conflict worker in the worktree), or undefined. */
export async function abandonRefusal(ctx: ChildCtx, rec: ChildRecord, confirmed: boolean): Promise<string | undefined> {
  const ws = rec.workspace ?? rec.workspaceCleaned;
  if (!ws) return undefined;
  const held = heldBy(ctx, { ...rec, workspace: ws });
  if (held) return `Not abandoned: ${held}. Stop it first, or wait for it to finish.`;
  if (confirmed) return undefined;
  const { unmerged, dirty } = await atStake(ctx, { ...rec, workspace: ws });
  if (unmerged === 0 && dirty === 0) return undefined;
  return `Not abandoned: ${ws.branch} has, or may have, unmerged commits or uncommitted files. This call deleted nothing. Call the tool again to have the user asked.`;
}

/** Discard a child's worktree and branch (the child must not be active). Unmerged commits need `confirmed` (the tool's gate). */
export async function abandonRec(ctx: ChildCtx, rec: ChildRecord, confirmed: boolean, stopped = ""): Promise<ToolOutcome> {
  const branch = (rec.workspace ?? rec.workspaceCleaned)?.branch;
  const res = await withWorktreeLock(ctx, rec.id, () => abandonLocked(ctx, rec, confirmed));
  if (!res.isError) childResolved(ctx, rec, false);
  // (line one is what the gate's used-yes check reads back)
  const used = branch && (confirmed || !res.isError) ? usedYes(branch) : "";
  return { ...res, text: [used, stopped, res.text].filter(Boolean).join("\n") };
}

async function abandonLocked(ctx: ChildCtx, rec: ChildRecord, confirmed: boolean): Promise<ToolOutcome> {
  const ws = rec.workspace ?? rec.workspaceCleaned;
  if (!ws) return fail(`"${rec.name}" has no worktree to abandon.`);
  const busy = (): string | undefined => {
    if (isActive(rec)) return `"${rec.name}" is still ${rec.state}: stop it first`;
    if (ctx.starting.has(rec.id) || ctx.resumeIntent.get(rec.id)) return `"${rec.name}" is being started or resumed: try again`;
    if (ctx.port.thread(rec.id)?.isRunning) return `the thread of "${rec.name}" is still running: stop it first`;
    return heldBy(ctx, { ...rec, workspace: ws });
  };
  const early = ctx.merging.has(rec.id) ? "a merge of it is running: wait for it" : busy();
  if (early) return fail(`Not abandoned: ${early}.`);
  ctx.merging.add(rec.id);
  let copy: AbandonedCopy;
  try {
    const refusal = await abandonRefusal(ctx, rec, confirmed);
    if (refusal) return fail(refusal);
    copy = await abandonChild(ws, async () => {
      await openChild(ctx, rec.id);
      const why = busy();
      if (why) throw new Error(`nothing was deleted: ${why}.`);
      ctx.port.thread(rec.id)?.closeAsChild();
    });
  } catch (e) {
    return fail(`Could not abandon ${ws.branch}: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    ctx.merging.delete(rec.id);
  }
  unfenceRoot(ws.path);
  delete rec.workspace;
  delete rec.workspaceCleaned;
  rec.abandoned = true;
  setPending(rec, []); // it can never be resumed
  ctx.guard.releaseAll(rec.id);
  ctx.persist();
  ctx.log.append(rec.id, "parent", "child", "stop", `abandoned ${ws.branch}`);
  return { text: `Abandoned ${ws.branch}: its worktree and branch are removed.\n${copyText(ws, copy, slugify(rec.name))}` };
}

/** `subagent_merge`: act on a child's branch: retry the merge, hand a conflict to a worker, give the owner the manual steps, or abandon it (`confirmed`: the owner said yes on a card). */
export async function mergeByName(ctx: ChildCtx, callerConversationId: string, name: string, action: string, confirmed = false): Promise<ToolOutcome> {
  const parent = ctx.port.threadOfConversation(callerConversationId);
  const rec = parent && name?.trim() ? byName(ctx.records, parent.summary.id, name.trim()) : undefined;
  if (!parent || !rec) return fail(`No subagent named "${name}" in this thread.`);
  if (action === "abandon" && (rec.workspace ?? rec.workspaceCleaned)) return abandonRec(ctx, rec, confirmed);
  if (!rec.workspace) return fail(`"${rec.name}" has no worktree: it was merged or abandoned, or it ran in a shared checkout.`);
  const feature = featureWsOf(ctx, rec);
  switch (action) {
    case "retry": {
      const held = heldBy(ctx, rec);
      if (held) return fail(`Not merged: ${held}. When it finishes the branch is merged again.`);
      return { text: await mergeRec(ctx, rec, false) };
    }
    case "manual":
      return feature ? { text: manualText(rec.workspace, feature) } : fail(`"${rec.name}" is a home child; ${homeText(rec, rec.workspace)}`);
    case "resolve": {
      if (!feature) return fail(`"${rec.name}" is a home child with no feature branch to rebase onto.`);
      const active = activeResolver(ctx.records, rec);
      if (active)
        return fail(`A conflict worker ("${active.name}", ${active.state}) is already resolving ${rec.workspace.branch}. Wait for it, or stop it first.`);
      const taken = ctx.records.filter((r) => r.parentThreadId === parent.summary.id).some((r) => r.name === `${rec.name}-resolve`);
      const out = await spawn(
        ctx,
        callerConversationId,
        {
          agent: "worker",
          task: conflictBrief(rec.workspace, feature),
          name: taken ? `${rec.name}-resolve-${randomUUID().slice(0, 4)}` : `${rec.name}-resolve`,
          cwd: rec.workspace.path,
          isolation: "none",
        },
        { resolves: rec.id },
      );
      if (out.isError) return out;
      return {
        text: `A worker is resolving the conflict in ${rec.workspace.path}; when it finishes, ${rec.workspace.branch} is merged again and you are told the outcome.`,
      };
    }
    default:
      return fail(`action must be "retry", "resolve", "manual" or "abandon", got ${JSON.stringify(action)}`);
  }
}

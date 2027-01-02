/** Spawn: the `subagents_list` / `subagent` tools, messaging a child by name, stopping it, and discarding a record. */
import { removeSuperseded } from "../cards/superseded-store.js";
import { randomUUID } from "node:crypto";
import { join, parse, resolve } from "node:path";
import { discoverAgents, formatRosterLines, loadAgent, type AgentIsolation, type DiscoverOptions } from "@wolfpack/agents";
import { TIERS, isTier } from "@wolfpack/engine";
import type { ConfigureOptions, ThinkingLevel } from "@wolfpack/engine/turn";
import { unmarkSubagentConversation } from "@wolfpack/engine/tools/fence.js";
import { byName, positionOf, uniqueName } from "./store/child-records.js";
import { mainState } from "./isolation/child-git.js";
import { childTools } from "./child-plan.js";
import { WORK_ID, formatElapsed, formatTokens } from "./child-text.js";
import { rewriteBrief } from "./child-brief.js";
import type { SubagentOptions, ToolOutcome, SpawnParams } from "./child-types.js";
import type { ChildRecord } from "./store/subagent-store.js";
import { childInstructions, workspaceRulesSection } from "@wolfpack/prompts";
import { workspace } from "../adapters/workspace.js";
import { type ChildCtx, fail } from "./child-ctx.js";
import { attach, beginStarting, deliverBrief, endStarting, flushPending, start, startInstall, stop, submitWhenInstalled } from "./child-start.js";
import { tell } from "./child-delivery.js";
import { abandonRec, abandonRefusal } from "./isolation/child-merge.js";
import { usedYes } from "./isolation/subagent-merge.js";
import { boundTask, dropWorkspace, planIsolation, resolveCwd } from "./isolation/child-isolation.js";
import { admit, pump, releaseSlot, type Admission } from "./child-slots.js";
const { wantsInstall, gitOk } = workspace();

function rosterOf(ctx: ChildCtx): DiscoverOptions {
  return {
    cwd: ctx.opts.workspace,
    agentDir: join(ctx.opts.wolfHome, "agent"),
    ...(ctx.opts.capabilities ? { capabilities: ctx.opts.capabilities as Record<string, boolean> } : {}),
    ...(ctx.opts.standardNeeds ? { standardNeeds: ctx.opts.standardNeeds } : {}),
    ...(ctx.opts.hubStandards ? { hubStandards: ctx.opts.hubStandards() } : {}),
  };
}

/** `subagents_list`: the roster, then the calling thread's children. */
export function list(ctx: ChildCtx, callerConversationId: string): ToolOutcome {
  const agents = discoverAgents(rosterOf(ctx)).filter((a) => !a.disableModelInvocation);
  const lines = formatRosterLines(agents);
  const out = [lines.length ? lines.join("\n") : "No subagent definitions found."];
  const caller = ctx.port.threadOfConversation(callerConversationId);
  const mine = caller ? ctx.records.filter((r) => r.parentThreadId === caller.summary.id) : [];
  if (mine.length > 0) {
    const now = Date.now();
    out.push(
      "\nYour sub-agents:\n" +
        mine
          .map((r) => {
            const secs = Math.floor(((r.finishedAt ? Date.parse(r.finishedAt) : now) - Date.parse(r.runStartedAt)) / 1000);
            return `• ${r.name} [${r.agent}] ${r.state} — ${formatElapsed(Math.max(0, secs))}${r.step && r.state === "running" ? `, ${r.step}` : ""}, ${formatTokens(r.tokens)} tokens`;
          })
          .join("\n"),
    );
  }
  return { text: out.join("\n") };
}

/** `subagent`: spawn a child and return at once. */
export async function spawn(ctx: ChildCtx, callerConversationId: string, params: SpawnParams, extra: { resolves?: string } = {}): Promise<ToolOutcome> {
  const parent = ctx.port.threadOfConversation(callerConversationId);
  if (!parent) return fail("Cannot spawn: the calling conversation is not a thread of this wolf.");
  // Depth 1: only home and feature threads spawn. (A child is not even offered the tool.)
  if (parent.summary.kind === "subagent") return fail("Sub-agents cannot spawn sub-agents. Do the work yourself, or ask your parent via ask.");

  if (parent.runOver) return fail("Cannot spawn: this loop run is finished, so a sub-agent could never report back. Do the work yourself in this thread.");

  try {
    await ctx.opts.beforeSpawn?.();
  } catch {
    /* the cached snapshot is used */
  }
  const roster = discoverAgents(rosterOf(ctx));
  const permitted = roster.map((a) => a.name).join(", ") || "(none)";
  if (!params.agent) return fail(`You must specify which agent to spawn via the "agent" field. Available agents: ${permitted}.`);
  const def = roster.find((a) => a.name === params.agent) ? loadAgent(params.agent, rosterOf(ctx)) : null;
  if (!def) return fail(`You may not spawn the "${params.agent}" agent — it is not a known agent. Available agents: ${permitted}.`);
  if (!params.task?.trim()) return fail("`task` (the brief) is required.");

  // From home a spawn needs a workspace (ADR 0038): a cwd, a profile pinned to its own dir, or a focus. The wolf's own dir is never a silent default.
  if (parent.summary.kind === "home" && params.cwd === undefined && !def.cwd && !ctx.port.focus.get(parent.summary.id)) {
    return fail(
      `Cannot spawn from the home thread without a workspace. Pass cwd (the project directory to work in), or focus this thread on a work item first.`,
    );
  }

  const tier = params.model ?? def.model ?? "smart";
  if (!isTier(tier)) return fail(`subagent model must be a tier (${TIERS.join("|")}), got ${JSON.stringify(tier)}`);
  let model: ReturnType<SubagentOptions["resolveTier"]>;
  try {
    model = ctx.opts.resolveTier(tier);
  } catch (e) {
    return fail(`Cannot resolve model tier "${tier}": ${e instanceof Error ? e.message : String(e)}`);
  }
  if (params.isolation !== undefined && params.isolation !== "worktree" && params.isolation !== "none")
    return fail(`isolation must be "worktree" or "none", got ${JSON.stringify(params.isolation)}`);

  // A profile that declares a cwd is pinned to it (the visualizer writes only into the fenced frames dir): the caller may not move it or isolate it elsewhere.
  if (def.cwd) {
    if (params.cwd !== undefined) return fail(`The "${def.name}" agent is pinned to its own working directory (${def.cwd}); remove the cwd parameter.`);
    if (params.isolation !== undefined && params.isolation !== (def.isolation ?? "none"))
      return fail(
        `The "${def.name}" agent is pinned to its own working directory and runs with isolation "${def.isolation ?? "none"}"; remove the isolation parameter.`,
      );
  }

  const { tools, missing } = childTools(def, ctx.opts.registeredTools());
  const name = uniqueName(ctx.records, parent.summary.id, params.name?.trim() || def.name);
  const id = `${ctx.port.name}/sub-${randomUUID().slice(0, 8)}`;
  const plan = await planIsolation(ctx, {
    parent,
    def,
    requested: params.isolation as AgentIsolation | undefined,
    cwd: resolveCwd(ctx, params.cwd, def, parent),
    name,
    id,
  });
  if (!plan.ok) return fail(plan.error);
  const { isolation, cwd, note: isolationNote } = plan;
  const now = new Date().toISOString();
  const taskId = WORK_ID.exec(params.task)?.[0] ?? boundTask(ctx, parent);
  // A worktree child is pointed at its own copy: paths of the main checkout in the brief are rewritten to it.
  const brief = plan.workspace ? rewriteBrief(params.task, plan.offLimits ?? [], plan.workspace.path) : params.task;

  // The main checkout is read in the background from here: a worktree child is blamed only for what changes after.
  const baselineP = plan.workspace ? mainState(plan.workspace.repo.mainDir) : Promise.resolve(undefined);
  const rules = await ctx.opts.workspaceRules?.(cwd).catch(() => workspaceRulesSection(null, "(undetermined)"));
  const init: ConfigureOptions = {
    model: { provider: model.provider, modelId: model.modelId },
    ...(model.thinking ? { thinkingLevel: model.thinking as ThinkingLevel } : {}),
    tools,
    cwd,
    instructions: childInstructions(def, name, cwd, plan.workspace ? { ws: plan.workspace, offLimits: plan.offLimits ?? [] } : undefined, rules),
  };
  let owned: Awaited<ReturnType<SubagentOptions["createOwned"]>>;
  try {
    owned = await ctx.opts.createOwned(parent.conv.id, init);
  } catch (e) {
    // (createOwned has already terminated the owner task if only the conversation failed)
    ctx.guard.releaseAll(id);
    if (plan.workspace) await dropWorkspace(ctx, plan.workspace);
    return fail(`Could not start the sub-agent: ${e instanceof Error ? e.message : String(e)}`);
  }

  let adm: Admission;
  try {
    adm = await admit(ctx, id, parent.summary.id);
  } catch (e) {
    await ctx.opts.releaseOwner(owned.taskId).catch((err) => ctx.port.onError(err));
    ctx.guard.releaseAll(id);
    if (plan.workspace) await dropWorkspace(ctx, plan.workspace);
    return fail(`Could not start the sub-agent: ${e instanceof Error ? e.message : String(e)}`);
  }
  const run = adm.run;
  // (the commit it was cut from: what a home child's unmerged commits are counted against)
  const base = plan.workspace ? await gitOk(plan.workspace.path, ["rev-parse", "HEAD"]).catch(() => undefined) : undefined;
  // (taken while the child was being set up, so only the wait for it, bounded by MAIN_STATE_MS, is added to a spawn)
  const mainWatch = await baselineP;
  const rec: ChildRecord = {
    id,
    conversationId: owned.conversation.id,
    ownerTaskId: owned.taskId,
    parentThreadId: parent.summary.id,
    agent: def.name,
    name,
    brief,
    tier,
    cwd,
    isolation,
    ...(plan.workspace ? { workspace: plan.workspace } : {}),
    ...(plan.guardDir ? { guardDir: plan.guardDir } : {}),
    ...(base ? { base } : {}),
    ...(mainWatch ? { mainWatch } : {}),
    ...(params.task !== brief ? { originalBrief: params.task } : {}),
    ...(extra.resolves ? { resolves: extra.resolves } : {}),
    state: run ? "running" : "queued",
    ...(adm.seq ? { queuedSeq: adm.seq } : {}),
    startedAt: now,
    runStartedAt: now,
    tokens: 0,
    ...(taskId ? { taskId } : {}),
    outbox: [],
  };
  // Registry first, like feature threads: a crash after this leaves a child wolfd re-attaches, never an orphan conversation.
  ctx.records.push(rec);
  ctx.opts.onChildStarted?.(String(owned.conversation.id), taskId, cwd);
  ctx.reserved.delete(id);
  ctx.persist();
  try {
    await attach(ctx, rec, owned.conversation);
  } catch (e) {
    await ctx.discard(rec);
    return fail(`Could not start the sub-agent: ${e instanceof Error ? e.message : String(e)}`);
  }
  // A writer's new worktree gets its dependencies linked from the shared pnpm store, in the background: the child
  // starts (and is told the outcome in one line) when that is over; spawn does not wait for it.
  const deferred = plan.workspace !== undefined && plan.guardDir !== undefined && wantsInstall(plan.workspace.path);
  if (deferred) startInstall(ctx, rec, plan.workspace!.path);
  let landed = false;
  if (run && deferred) {
    void submitWhenInstalled(ctx, rec, beginStarting(ctx, id));
  } else if (run) {
    const token = beginStarting(ctx, id);
    try {
      await deliverBrief(ctx, rec, owned.conversation);
      landed = true;
    } catch (e) {
      endStarting(ctx, id, token);
      await ctx.discard(rec);
      return fail(`Sub-agent "${name}" could not start: ${e instanceof Error ? e.message : String(e)}`);
    }
    endStarting(ctx, id, token);
  }
  ctx.log.append(rec.id, "parent", "child", "brief", brief);
  ctx.announce(rec);
  if (landed) {
    const thread = ctx.port.thread(id);
    if (thread) await flushPending(ctx, rec, thread); // (messages that came in while the brief was being submitted)
  }
  if (!run) {
    ctx.shownPosition.set(id, positionOf(ctx.records, rec)); // (announced just above)
    void pump(ctx); // (a slot may have freed while this spawn was being set up; also starts the poll)
  }

  const notes = [
    missing.length
      ? `Notice: this runtime has no ${missing.join(", ")} tool${missing.length > 1 ? "s" : ""}; the sub-agent runs without ${missing.length > 1 ? "them" : "it"}.`
      : "",
    isolationNote,
  ].filter(Boolean);
  return {
    text:
      (notes.length ? `${notes.join(" ")} ` : "") +
      (run
        ? `Sub-agent "${name}" launched and is now running. `
        : `Sub-agent "${name}" is queued (position ${positionOf(ctx.records, rec)}): ${ctx.maxRunning} sub-agents per wolf and ${ctx.pool.hostMax} per host run at once. It starts by itself when a slot frees. `) +
      `Do NOT generate or assume any results — you have no idea what the sub-agent will do or produce. ` +
      `The results will be delivered to you automatically as a steer message when the sub-agent finishes. ` +
      `Until then, move on to other work or tell the user you're waiting.` +
      (ctx.opts.capabilities?.isolate === false ? ` Tasks in this workspace share the folder; avoid editing the same files concurrently.` : "") +
      (plan.workspace
        ? ` Briefs are rewritten automatically; don't send path corrections. When the child's task is shipped (task_done), its branch is merged into the feature branch automatically. Don't merge by hand; use subagent_merge only after a merge conflict or when asked.`
        : ""),
  };
}

/** `subagent_message`: steer a running child, or resume a finished or waiting one. The next result is delivered again. */
export async function message(ctx: ChildCtx, callerConversationId: string, name: string, message: string): Promise<ToolOutcome> {
  const parent = ctx.port.threadOfConversation(callerConversationId);
  if (!name?.trim()) return fail("Provide the subagent's `name` to steer (if running) or resume (if finished).");
  if (!message?.trim()) return fail("`message` is required.");
  const rec = parent ? byName(ctx.records, parent.summary.id, name.trim()) : undefined;
  if (!rec) {
    const known = parent ? ctx.records.filter((r) => r.parentThreadId === parent.summary.id).map((r) => r.name) : [];
    return fail(
      `No subagent named "${name}" in this thread. ` +
        (known.length ? `Known subagents: ${known.join(", ")}.` : "No subagents have been spawned in this thread yet."),
    );
  }
  try {
    const was = rec.state;
    await ctx.send(rec, message, "parent", "steer");
    return {
      text:
        was === "running"
          ? `Message delivered to sub-agent "${rec.name}". Its result will arrive as a steer message.`
          : `Sub-agent "${rec.name}" resumed with your message. Its result will arrive as a steer message; don't poll.`,
    };
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
}

/** `subagent_stop`: cancel a child's turn; with `abandon`, also discard its worktree and branch (the tool gates unmerged work on the owner's yes). */
export async function stopByName(ctx: ChildCtx, callerConversationId: string, name: string, abandon = false, confirmed = false): Promise<ToolOutcome> {
  const parent = ctx.port.threadOfConversation(callerConversationId);
  const rec = parent && name?.trim() ? byName(ctx.records, parent.summary.id, name.trim()) : undefined;
  if (!rec) return fail(`No subagent named "${name}" in this thread.`);
  if (abandon) {
    const refusal = await abandonRefusal(ctx, rec, confirmed);
    const branch = (rec.workspace ?? rec.workspaceCleaned)?.branch;
    if (refusal) return fail(confirmed ? `${usedYes(branch!)}\n${refusal}` : refusal);
  }
  const stopped = await stop(ctx, rec.id, "parent");
  if (!abandon) return stopped;
  return abandonRec(ctx, rec, confirmed, stopped.text);
}

/** Undo a spawn that did not get going: forget the child, close its thread, end its owner task. */
export async function discard(ctx: ChildCtx, rec: ChildRecord): Promise<void> {
  ctx.records = ctx.records.filter((r) => r !== rec);
  ctx.guard.releaseAll(rec.id);
  releaseSlot(ctx, rec);
  ctx.persist();
  unmarkSubagentConversation(rec.conversationId);
  if (rec.workspace) await dropWorkspace(ctx, rec.workspace);
  await ctx.port.detachChild(rec.id).catch((e) => ctx.port.onError(e));
  await ctx.opts.releaseOwner(rec.ownerTaskId).catch((e) => ctx.port.onError(e));
  removeSuperseded(ctx.port.den, rec.id);
}

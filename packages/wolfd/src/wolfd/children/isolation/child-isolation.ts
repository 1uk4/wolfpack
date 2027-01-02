/** Isolation: where a child runs (its own worktree, the feature workspace, or the shared checkout) and the workspace helpers. */
import { isAbsolute, join, parse, relative, resolve } from "node:path";
import { parseCommaList, type AgentDefinition, type AgentIsolation } from "@wolfpack/agents";
import { fenceViolation, unfenceRoot } from "@wolfpack/engine/tools/fence.js";
import { holderName } from "../store/child-records.js";
import { featureSlug } from "../child-plan.js";
import { CWD_MOVE_NOTE, slugify } from "../child-text.js";
import { childOffLimits, insideGit, realpathOr } from "./child-paths.js";
import { type ThreadRuntime } from "../../threads/thread.js";
import { loadThreads, setThreadWorkspace, type SavedThread } from "../../threads/threads.js";
import { type RepoInfo, type Workspace } from "@wolfpack/workspaces";
import { workspace } from "../../adapters/workspace.js";
import { type ChildCtx } from "../child-ctx.js";
import { spawn } from "../child-spawn.js";
const {
  abandonChild,
  gitOk,
  createChildWorkspace,
  createHomeChildWorkspace,
  defaultIsolation,
  ensureFeatureWorkspace,
  isWriter,
  repoOf,
  resolveWorkspacesRoot,
  workspaceConflict,
  featureBranch,
} = workspace();

/** Remove a child worktree and branch that never ran (errors are reported, not thrown). */
export async function dropWorkspace(ctx: ChildCtx, ws: Workspace): Promise<void> {
  ctx.installs.abortAt(ws.path);
  unfenceRoot(ws.path);
  await abandonChild(ws).catch((e) => leftover(ctx, ws, e));
}

/** A worktree that could not be removed: logged, so it never replaces the error being handled. */
function leftover(ctx: ChildCtx, ws: Workspace, e: unknown): void {
  ctx.port.onError(new Error(`leftover worktree ${ws.path} was not removed: ${e instanceof Error ? e.message : String(e)}`));
}

/**
 * Where a spawn runs. Isolation is the explicit request, else the profile's, else a worktree for a writer in a git
 * cwd (outside git always none, and no git runs). A worktree child gets its own branch: from the feature branch for a
 * feature thread (created, and the thread moved into it, on the first one), else from the current HEAD of the cwd's
 * repo (merging it back is left to the caller). A writer left in a shared checkout is refused while another writer
 * holds it: a running child, or another home/feature thread mid-turn there (the calling thread does not count).
 */
export async function planIsolation(
  ctx: ChildCtx,
  a: { parent: ThreadRuntime; def: AgentDefinition; requested: AgentIsolation | undefined; cwd: string; name: string; id: string },
): Promise<
  | { ok: true; isolation: AgentIsolation; cwd: string; note: string; workspace?: Workspace; guardDir?: string; offLimits?: string[] }
  | { ok: false; error: string }
> {
  const tools = parseCommaList(a.def.tools);
  const writer = isWriter(tools);
  // A pinned cwd that is a fenced root registered at boot (the frames dir) needs no git checkout or writer guard, even when a parent dir (such as $HOME) is a repo.
  // Any other pinned cwd (a project or user profile can set one) gets the normal planning. (fenceViolation names a path outside the fence only when cwd is inside one.)
  const inFencedRoot = !!a.def.cwd && fenceViolation(a.cwd, parse(a.cwd).root) !== undefined;
  const inGit = inFencedRoot ? false : insideGit(a.cwd);
  const want = a.requested ?? defaultIsolation({ ...(tools ? { tools } : {}), ...(a.def.isolation ? { isolation: a.def.isolation } : {}) }, inGit);
  const inPlace = (note = ""): { ok: true; isolation: "none"; cwd: string; note: string } => ({ ok: true, isolation: "none", cwd: a.cwd, note });
  const notGit = want === "worktree" ? "Notice: the working directory is not in a git repository; the sub-agent runs there without a worktree." : "";
  // The isolate capability (01 Adapters): a workspace without it never gets a worktree, a branch or a writer guard.
  if (ctx.opts.capabilities?.isolate === false)
    return inPlace(
      want === "worktree"
        ? "Notice: this workspace has no isolate capability (folder adapter); the sub-agent runs in the working directory without a worktree."
        : "",
    );
  if (!inGit) return inPlace(notGit);
  const repo = await repoOf(a.cwd).catch(() => null);
  if (!repo) {
    if (!writer) return inPlace();
    return {
      ok: false,
      error: `Refused: ${a.cwd} is inside a git checkout but git cannot read it (a repository without commits, or a safe.directory setting?), so a writer cannot be isolated or guarded there. Fix the repository, or spawn a read-only agent.`,
    };
  }

  if (want === "none") {
    if (!writer) return inPlace();
    const others = await otherWriters(ctx, a.parent.summary.id);
    const holder = ctx.guard.holder(repo.toplevel);
    const busy = holder !== undefined ? holderName(ctx.records, holder) : others.find((o) => o.toplevel === repo.toplevel)?.who;
    if (busy !== undefined) {
      return {
        ok: false,
        error: `Refused: ${busy} is already writing in ${repo.toplevel}, and two writers in one checkout overwrite each other. Spawn this sub-agent with isolation: "worktree" (its own branch and worktree), or wait for the other to finish.`,
      };
    }
    ctx.guard.acquire(repo.toplevel, a.id);
    return { ok: true, isolation: "none", cwd: a.cwd, note: "", guardDir: repo.toplevel };
  }

  let made: { ws: Workspace; moved?: Workspace };
  try {
    made = await childWorkspace(ctx, a.parent, repo, a.cwd, a.name, a.id);
  } catch (e) {
    return { ok: false, error: `Could not create the worktree: ${e instanceof Error ? e.message : String(e)}` };
  }
  const { ws, moved } = made;
  const inner = relative(repo.toplevel, realpathOr(a.cwd));
  if (writer) ctx.guard.acquire(ws.path, a.id);
  const featurePath = savedThread(ctx, a.parent)?.workspace?.path;
  const offLimits = childOffLimits(ws, [repo.mainDir, repo.toplevel, ...(featurePath ? [featurePath] : [])]);
  const note =
    (moved ? `This thread now works in ${moved.path} on ${moved.branch}; use paths there. ${CWD_MOVE_NOTE} ` : "") +
    `Give sub-agents paths relative to the repo, never the main checkout's absolute path (${repo.mainDir}): a worktree sub-agent works in its own copy, and a brief that names the main checkout sends its work there.`;
  return {
    ok: true,
    isolation: "worktree",
    cwd: inner && !inner.startsWith("..") ? join(ws.path, inner) : ws.path,
    note,
    workspace: ws,
    offLimits,
    ...(writer ? { guardDir: ws.path } : {}),
  };
}

/** The child's worktree: off the feature branch for a feature thread in this repo, else off the cwd's HEAD. `moved` is set when this spawn created the feature workspace and moved the thread. */
async function childWorkspace(
  ctx: ChildCtx,
  parent: ThreadRuntime,
  repo: RepoInfo,
  cwd: string,
  name: string,
  id: string,
): Promise<{ ws: Workspace; moved?: Workspace }> {
  const root = workspacesRoot(ctx);
  const parentCwd = parentCwdOf(ctx, parent);
  // The id suffix makes every child branch fresh: a retry never reuses what a failed spawn left.
  const childSlug = `${slugify(name)}-${id.split("sub-").pop()}`;
  if (parent.summary.kind === "feature" && insideGit(parentCwd)) {
    const parentRepo = await repoOf(parentCwd).catch(() => null);
    if (parentRepo && parentRepo.mainDir === repo.mainDir) {
      const { ws: featureWs, created } = await featureWorkspace(ctx, parent, parentRepo, parentCwd);
      const ws = await createChildWorkspace({ root, featureWs, featureSlug: featureWs.branch.replace(/^feat\//, ""), childSlug });
      return created ? { ws, moved: featureWs } : { ws };
    }
  }
  return { ws: await createHomeChildWorkspace({ root, repo, childSlug, baseDir: cwd }) };
}

/**
 * The feature thread's workspace, created on the first worktree spawn: `feat/<id>-<title>` cut from the thread's
 * current HEAD, the thread's cwd (and prompt) moved into it, then saved on the thread. Serialised per repo, so two
 * threads never race for a branch. Refuses a branch or path that already exists and is not this thread's.
 */
function featureWorkspace(
  ctx: ChildCtx,
  parent: ThreadRuntime,
  repo: RepoInfo,
  baseDir: string,
  baseRef?: string,
): Promise<{ ws: Workspace; created: boolean }> {
  const key = repo.mainDir;
  const run = async (): Promise<{ ws: Workspace; created: boolean }> => {
    const saved = savedThread(ctx, parent);
    if (saved?.workspace) return { ws: saved.workspace, created: false };
    const root = workspacesRoot(ctx);
    const slug = featureSlug(parent, saved);
    const taken = await workspaceConflict({ root, repo, branch: featureBranch(slug) });
    if (taken)
      throw new Error(
        `the feature workspace for this thread would be ${featureBranch(slug)}, but ${taken} and it is not recorded as this thread's workspace. Move or delete it, then spawn again; nothing was changed.`,
      );
    const ws = await ensureFeatureWorkspace({ root, repo, featureSlug: slug, baseDir, ...(baseRef ? { baseRef } : {}) });
    try {
      await parent.conv.configure({ cwd: ws.path, ...(ctx.opts.instructionsFor ? { instructions: await ctx.opts.instructionsFor(ws.path) } : {}) });
      const base = baseRef ? `origin/${baseRef}` : await gitOk(baseDir, ["branch", "--show-current"]).catch(() => "");
      setThreadWorkspace(ctx.port.den, parent.summary.id, ws, (e) => ctx.port.onError(e), base || undefined, baseRef);
    } catch (e) {
      await abandonChild(ws).catch((err) => leftover(ctx, ws, err));
      throw e;
    }
    return { ws, created: true };
  };
  const next = (ctx.featureLocks.get(key) ?? Promise.resolve()).then(run, run);
  const tail = next.catch(() => undefined);
  ctx.featureLocks.set(key, tail);
  void tail.then(() => {
    if (ctx.featureLocks.get(key) === tail) ctx.featureLocks.delete(key);
  });
  return next;
}

/**
 * The feature worktree of a feature thread, for a handoff: created once (feat/<last 7 of the work id>-<title>, cut from the
 * home cwd's HEAD, the wolf's working branch), then reused. A no-op outside a git checkout.
 */
export async function ensureFeatureThreadWorkspace(
  ctx: ChildCtx,
  threadId: string,
  baseRef?: string,
): Promise<{ ws: Workspace; created: boolean } | undefined> {
  const t = ctx.port.thread(threadId);
  if (!t || t.summary.kind !== "feature") return undefined;
  if (ctx.opts.capabilities?.isolate === false) return undefined; // folder adapter: feature threads share the folder
  const base = ctx.opts.workspace;
  if (!base || !insideGit(base)) return undefined;
  const repo = await repoOf(base).catch(() => null);
  return repo ? featureWorkspace(ctx, t, repo, base, baseRef) : undefined;
}

/** Take back a worktree a handoff just created: remove it and its branch, drop the saved workspace, point the thread at the home cwd again. */
export async function undoFeatureThreadWorkspace(ctx: ChildCtx, threadId: string, ws: Workspace): Promise<void> {
  const t = ctx.port.thread(threadId);
  await abandonChild(ws).catch((e) => leftover(ctx, ws, e));
  try {
    setThreadWorkspace(ctx.port.den, threadId, undefined, (e) => ctx.port.onError(e));
  } catch (e) {
    ctx.port.onError(e);
  }
  const home = ctx.opts.workspace;
  if (t && home)
    await t.conv
      .configure({ cwd: home, ...(ctx.opts.instructionsFor ? { instructions: await ctx.opts.instructionsFor(home) } : {}) })
      .catch((e) => ctx.port.onError(e));
}

function savedThread(ctx: ChildCtx, parent: ThreadRuntime): SavedThread | undefined {
  return parent.summary.kind === "feature" ? loadThreads(ctx.port.den, (e) => ctx.port.onError(e)).find((t) => t.id === parent.summary.id) : undefined;
}

function workspacesRoot(ctx: ChildCtx): string {
  return ctx.opts.workspacesRoot ?? resolveWorkspacesRoot(ctx.opts.wolfHome);
}

/** A home or feature thread's cwd: a feature thread lives in its workspace once it has one. */
function parentCwdOf(ctx: ChildCtx, parent: ThreadRuntime): string {
  return savedThread(ctx, parent)?.workspace?.path ?? ctx.opts.workspace;
}

/** Home and feature threads other than the caller that are mid-turn, with the git toplevel they work in. */
async function otherWriters(ctx: ChildCtx, callerId: string): Promise<{ who: string; toplevel: string }[]> {
  const saved = loadThreads(ctx.port.den, (e) => ctx.port.onError(e));
  const out: { who: string; toplevel: string }[] = [];
  for (const id of [`${ctx.port.name}/home`, ...saved.map((t) => t.id)]) {
    const t = id === callerId ? undefined : ctx.port.thread(id);
    if (!t?.isRunning) continue;
    const cwd = saved.find((s) => s.id === id)?.workspace?.path ?? ctx.opts.workspace;
    const repo = insideGit(cwd) ? await repoOf(cwd).catch(() => null) : null;
    if (repo) out.push({ who: `the ${t.summary.title ?? id} thread (mid-turn)`, toplevel: repo.toplevel });
  }
  return out;
}

export function resolveCwd(ctx: ChildCtx, requested: string | undefined, def: AgentDefinition, parent: ThreadRuntime): string {
  if (requested) return isAbsolute(requested) ? requested : resolve(parentCwdOf(ctx, parent), requested);
  if (def.cwd) return isAbsolute(def.cwd) ? def.cwd : resolve(ctx.opts.wolfHome, "agent", def.cwd);
  return parentCwdOf(ctx, parent);
}

export function boundTask(ctx: ChildCtx, parent: ThreadRuntime): string | undefined {
  try {
    return ctx.port.focus.get(parent.summary.id)?.itemId;
  } catch {
    return undefined;
  }
}

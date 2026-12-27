import { existsSync } from "node:fs";
import {
  WorkspaceCleanupApplyBodySchema,
  WorkspaceCleanupPlanBodySchema,
  WorkspaceRebuildBodySchema,
  WorkspaceRebuildPlanBodySchema,
} from "@wolfpack/protocol";
import { HttpError } from "../http-error.js";
import type { RouteCtx, RouteDef } from "./router.js";
import {
  resolveRepoParam,
  threadChangeList,
  threadChangeSet,
  viewValidated,
  workspaceBaseDiff,
  workspaceDiff,
  workspaceFile,
  workspaceTree,
} from "../workspace/workspace-api.js";
import { resolveContext } from "../workspace/workspace-contexts.js";
import { workspaceListing } from "../workspace/workspace-listing.js";

function parseOpsBody<T>(
  schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: { message?: string }[] } } },
  raw: unknown,
): T {
  const r = schema.safeParse(raw);
  if (!r.success) throw new HttpError("invalid_request", `invalid body: ${r.error.issues[0]?.message ?? "see the route schema"}`);
  return r.data;
}

/** Optional `repo=<rel path>` query: the op runs on that repo inside the body's workspace root. */
async function withRepo<T extends { root: string }>(c: RouteCtx, body: T): Promise<T> {
  const repo = c.url.searchParams.get("repo");
  return repo ? { ...body, root: (await resolveRepoParam(c.svc.ws.api(), body.root, repo)) ?? body.root } : body;
}

/** The header git tree, the Workspace API reads, the workspace events stream and the rebuild/cleanup ops. */
export function workspaceRoutes(): RouteDef[] {
  const q = (c: RouteCtx, k: string) => c.url.searchParams.get(k);
  return [
    {
      key: "GET /v1/threads/:id/workspace/status",
      handler: async (c) => {
        const t = c.svc.checkThread(c.params.id);
        const ws = await c.svc.threads.workspaceOf(t);
        if (!ws) throw new HttpError("not_found", `thread ${t.summary.id} has no git workspace`);
        return c.json(200, await c.svc.threads.gitInfo().status(ws, c.svc.threads.subagents()?.liveWorktrees(t.summary.id) ?? []));
      },
    },
    {
      key: "GET /v1/workspaces/:id/branches",
      handler: async (c) => {
        const { svc, params } = c;
        const dir = svc.opts.workspace;
        if (svc.opts.workspaceId && params.id !== svc.opts.workspaceId) throw new HttpError("not_found", `workspace ${params.id} is not served by this wolf`);
        if (!dir || svc.opts.capabilities?.status === false) throw new HttpError("not_found", `workspace ${params.id} has no git status`);
        const gitInfo = svc.threads.gitInfo();
        // The wolf's own checked-out branch is home; the main checkout's when the wolf's directory is detached (a fully detached repo keeps "HEAD", as before).
        const here = await gitInfo.branchOf(dir);
        const home = here && here !== "HEAD" ? here : await gitInfo.mainBranch(dir);
        if (!home) throw new HttpError("not_found", `workspace ${params.id} is not a git checkout`);
        const tree = await gitInfo.branches(dir, home, params.id!);
        // Live threads by branch (a parent thread wins over its subagent), work items by the `feat/<id>-` name.
        const live = new Map<string, string>();
        const baseOf = new Map<string, string>(); // branch -> the base its thread was cut from
        for (const t of svc.threads.all()) {
          if (t.threadSummary().archived) continue;
          const ws = await svc.threads.workspaceOf(t).catch(() => undefined);
          // Gone: archived above, or its checkout no longer exists on disk. The branch row stays; only the thread link goes.
          if (ws && !existsSync(ws.path)) continue;
          const b = ws?.branch;
          if (b && (!live.has(b) || t.threadSummary().kind !== "subagent")) live.set(b, t.summary.id);
          if (b && ws?.base) baseOf.set(b, ws.base.replace(/^origin\//, ""));
        }
        const known = new Set(tree.branches.map((b) => b.name));
        const workDomain = svc.opts.domains?.length === 1 ? svc.opts.domains[0] : undefined;
        return c.json(200, {
          ...tree,
          branches: tree.branches.map((b) => {
            const w = b.kind === "feature" ? /^feat\/([A-Za-z0-9]{7})-/.exec(b.name) : null;
            const thread = live.get(b.name);
            const base = baseOf.get(b.name);
            const parent = b.kind === "feature" && base && base !== b.name && known.has(base) ? base : b.parent;
            return { ...b, parent, ...(thread ? { thread } : {}), ...(w && workDomain ? { workId: `work-${workDomain}-${w[1]}` } : {}) };
          }),
        });
      },
    },
    { key: "GET /v1/wolves/:name/workspace/events", wolfScoped: true, handler: (c) => c.svc.ws.events().subscribe(c.req, c.res) },
    {
      key: "POST /v1/wolves/:name/workspace/cleanup/plan",
      wolfScoped: true,
      handler: async (c) => c.json(200, await c.svc.ws.ops().cleanupPlan(await withRepo(c, parseOpsBody(WorkspaceCleanupPlanBodySchema, await c.body())))),
    },
    {
      key: "POST /v1/wolves/:name/workspace/cleanup/apply",
      wolfScoped: true,
      handler: async (c) => c.json(200, await c.svc.ws.ops().cleanupApply(await withRepo(c, parseOpsBody(WorkspaceCleanupApplyBodySchema, await c.body())))),
    },
    {
      key: "POST /v1/wolves/:name/workspace/rebuild/plan",
      wolfScoped: true,
      handler: async (c) => c.json(200, await c.svc.ws.ops().rebuildPlan(await withRepo(c, parseOpsBody(WorkspaceRebuildPlanBodySchema, await c.body())))),
    },
    {
      key: "POST /v1/wolves/:name/workspace/rebuild",
      wolfScoped: true,
      handler: async (c) => c.json(202, await c.svc.ws.ops().rebuildStart(await withRepo(c, parseOpsBody(WorkspaceRebuildBodySchema, await c.body())))),
    },
    { key: "GET /v1/wolves/:name/workspace/rebuild/:jobId", wolfScoped: true, handler: (c) => c.json(200, c.svc.ws.ops().rebuildJob(c.params.jobId)) },
    { key: "DELETE /v1/wolves/:name/workspace/rebuild/:jobId", wolfScoped: true, handler: (c) => c.json(200, c.svc.ws.ops().rebuildAbort(c.params.jobId)) },
    {
      key: "GET /v1/wolves/:name/workspace/tree",
      wolfScoped: true,
      handler: async (c) => {
        const { ws } = c.svc;
        const api = ws.api();
        const base = q(c, "root") ?? resolveContext(ws.contexts(), q(c, "workspace"), ws.defaultContext())?.dir ?? null;
        const target = await resolveRepoParam(api, base, q(c, "repo"));
        await viewValidated(api, target, (r) => ws.viewRoot(r));
        return c.json(200, await workspaceTree(api, target, q(c, "fresh") === "1"));
      },
    },
    {
      key: "GET /v1/threads/:id/changes",
      handler: (c) => {
        c.svc.checkThread(c.params.id);
        return c.json(200, threadChangeList(c.svc.ws.api(), c.params.id, c.svc.ws.contexts().get(q(c, "workspace") ?? "")?.dir));
      },
    },
    {
      key: "GET /v1/threads/:id/changes/:setId",
      handler: (c) => {
        c.svc.checkThread(c.params.id);
        return c.json(200, threadChangeSet(c.svc.ws.api(), c.params.id, c.params.setId));
      },
    },
    {
      key: "GET /v1/wolves/:name/workspace/diff",
      wolfScoped: true,
      handler: async (c) => c.json(200, await workspaceDiff(c.svc.ws.api(), q(c, "set"), q(c, "path"))),
    },
    {
      key: "GET /v1/wolves/:name/workspace/base-diff",
      wolfScoped: true,
      handler: async (c) => c.json(200, await workspaceBaseDiff(c.svc.ws.api(), q(c, "set"))),
    },
    {
      key: "GET /v1/wolves/:name/workspace/listing",
      wolfScoped: true,
      handler: async (c) => {
        await viewValidated(c.svc.ws.api(), q(c, "root"), (r) => c.svc.ws.viewRoot(r));
        return c.json(200, await workspaceListing(c.svc.ws.api(), q(c, "root"), q(c, "dir")));
      },
    },
    {
      key: "GET /v1/wolves/:name/workspace/file",
      wolfScoped: true,
      handler: async (c) => c.json(200, await workspaceFile(c.svc.ws.api(), q(c, "root"), q(c, "path"), q(c, "max"))),
    },
  ];
}

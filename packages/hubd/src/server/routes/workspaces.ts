import { HubError } from "../errors.js";
import { WorkspaceCreateBodySchema, WorkspaceDocDeleteQuerySchema, WorkspaceDocPutBodySchema, WorkspaceUpdateBodySchema } from "@wolfpack/protocol";
import { deleteDoc, getDoc, listDocRevisions, listDocs, putDoc } from "../../services/workspaces/workspace-docs.js";
import { parseBody, send } from "../http.js";
import type { Handler } from "../router.js";

export const WORKSPACES_ROUTE_NAMES = [
  "hubListWorkspaces",
  "hubGetWorkspace",
  "hubCreateWorkspace",
  "hubPatchWorkspace",
  "hubDeleteWorkspace",
  "hubPutWorkspaceShape",
  "hubGetWorkspaceInstructions",
  "hubGetWorkspaceDoc",
  "hubListWorkspaceDocRevisions",
  "hubPutWorkspaceDoc",
  "hubDeleteWorkspaceDoc",
] as const;
type Name = (typeof WORKSPACES_ROUTE_NAMES)[number];

const putOrDeleteDoc: Handler = async (ctx, { req, res, url, params, identity, m }) => {
  const caller = ctx.gates.ownerCaller(identity);
  await ctx.workspaceRoutes.get(params.id!);
  const by = ctx.writerActor.getStore()?.actor?.id ?? caller.tokenId;
  const doc =
    m.name === "hubPutWorkspaceDoc"
      ? await (async () => {
          const b = parseBody(WorkspaceDocPutBodySchema, await ctx.readBody(req));
          return putDoc(ctx.dataDir, params.id!, params.name!, b.text, b.basedOnRevision, by);
        })()
      : await deleteDoc(
          ctx.dataDir,
          params.id!,
          params.name!,
          parseBody(WorkspaceDocDeleteQuerySchema, Object.fromEntries(url.searchParams)).basedOnRevision,
          by,
        );
  ctx.bus.emitV1(
    "workspace.instructions-changed",
    { workspace: params.id!, name: doc.name, revision: doc.revision, deleted: doc.deleted },
    ctx.writerActor.getStore()?.actor ?? { kind: "system", id: "hub" },
    params.id!,
  );
  return send(res, 200, { revision: doc.revision });
};

const routes: Record<Name, Handler> = {
  hubListWorkspaces: async (ctx, { res }) => send(res, 200, await ctx.workspaceRoutes.list()),
  hubGetWorkspace: async (ctx, { res, params }) => send(res, 200, await ctx.workspaceRoutes.get(params.id!)),
  hubCreateWorkspace: async (ctx, { req, res, identity }) => {
    ctx.gates.ownerCaller(identity);
    return send(res, 201, await ctx.workspaceRoutes.create(parseBody(WorkspaceCreateBodySchema, await ctx.readBody(req))));
  },
  hubPatchWorkspace: async (ctx, { req, res, params, identity }) => {
    ctx.gates.ownerCaller(identity);
    return send(res, 200, await ctx.workspaceRoutes.update(params.id!, parseBody(WorkspaceUpdateBodySchema, await ctx.readBody(req)).settings));
  },
  hubDeleteWorkspace: async (ctx, { res, params, identity }) => {
    ctx.gates.ownerCaller(identity);
    return send(res, 200, await ctx.workspaceRoutes.remove(params.id!));
  },
  hubPutWorkspaceShape: async (ctx, { req, res, params, identity }) => {
    ctx.gates.ownerCaller(identity);
    return send(res, 200, await ctx.workspaceRoutes.pushShape(params.id!, await ctx.readBody(req)));
  },
  hubGetWorkspaceInstructions: async (ctx, { res, url, params }) => {
    await ctx.workspaceRoutes.get(params.id!); // 404 for an unknown workspace
    return send(res, 200, await listDocs(ctx.dataDir, params.id!, url.searchParams.get("text") === "1"));
  },
  hubGetWorkspaceDoc: async (ctx, { res, params }) => {
    await ctx.workspaceRoutes.get(params.id!);
    const doc = await getDoc(ctx.dataDir, params.id!, params.name!);
    if (!doc) throw new HubError("not_found", `no document "${params.name}"`);
    return send(res, 200, doc);
  },
  hubListWorkspaceDocRevisions: async (ctx, { res, params }) => {
    await ctx.workspaceRoutes.get(params.id!);
    return send(res, 200, { items: await listDocRevisions(ctx.dataDir, params.id!, params.name!), next: null });
  },
  hubPutWorkspaceDoc: putOrDeleteDoc,
  hubDeleteWorkspaceDoc: putOrDeleteDoc,
};

export function createHubWorkspacesRoutes(): Record<Name, Handler> {
  return routes;
}

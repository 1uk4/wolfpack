import { WorkspaceDocDeleteQuerySchema, WorkspaceDocPutBodySchema } from "@wolfpack/protocol";
import { deletePackSkill, getPackSkill, listPackSkillRevisions, listPackSkills, putPackSkill } from "../../services/workspaces/pack-skill-docs.js";
import { HubError } from "../errors.js";
import { parseBody, send } from "../http.js";
import type { Handler } from "../router.js";

export const PACK_SKILLS_ROUTE_NAMES = ["hubListPackSkills", "hubGetPackSkill", "hubListPackSkillRevisions", "hubPutPackSkill", "hubDeletePackSkill"] as const;
type Name = (typeof PACK_SKILLS_ROUTE_NAMES)[number];

const putOrDelete: Handler = async (ctx, { req, res, url, params, identity, m }) => {
  const caller = ctx.gates.ownerCaller(identity);
  const by = ctx.writerActor.getStore()?.actor?.id ?? caller.tokenId;
  let doc;
  if (m.name === "hubPutPackSkill") {
    const b = parseBody(WorkspaceDocPutBodySchema, await ctx.readBody(req));
    doc = await putPackSkill(ctx.dataDir, params.id!, b.text, b.basedOnRevision, by);
  } else {
    const q = parseBody(WorkspaceDocDeleteQuerySchema, Object.fromEntries(url.searchParams));
    doc = await deletePackSkill(ctx.dataDir, params.id!, q.basedOnRevision, by);
  }
  ctx.bus.emitV1(
    "pack.skills-changed",
    { id: doc.name, revision: doc.revision, deleted: doc.deleted },
    ctx.writerActor.getStore()?.actor ?? { kind: "system", id: "hub" },
  );
  return send(res, 200, { revision: doc.revision });
};

const routes: Record<Name, Handler> = {
  hubListPackSkills: async (ctx, { res, url }) => send(res, 200, { skills: await listPackSkills(ctx.dataDir, url.searchParams.get("text") === "1") }),
  hubGetPackSkill: async (ctx, { res, params }) => {
    const doc = await getPackSkill(ctx.dataDir, params.id!);
    if (!doc) throw new HubError("not_found", `no pack skill "${params.id}"`);
    return send(res, 200, doc);
  },
  hubListPackSkillRevisions: async (ctx, { res, params }) => send(res, 200, { items: await listPackSkillRevisions(ctx.dataDir, params.id!), next: null }),
  hubPutPackSkill: putOrDelete,
  hubDeletePackSkill: putOrDelete,
};

export function createHubPackSkillsRoutes(): Record<Name, Handler> {
  return routes;
}

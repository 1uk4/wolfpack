import { HubError } from "../errors.js";
import { writeActor } from "../actor.js";
import { parseBody, send } from "../http.js";
import { NOT_ASSIGNEE } from "../../services/work/work-writes.js";
import { PostWorkObservationsBodySchema } from "@wolfpack/protocol";
import { WORK_ID } from "@wolfpack/work";
import { loadWorkState } from "@wolfpack/kb-store/client";
import type { Handler } from "../router.js";

export const WORK_OBSERVATIONS_ROUTE_NAMES = ["hubPostWorkObservations", "hubGetWorkObservations", "hubFlushWorkObservations"] as const;
type Name = (typeof WORK_OBSERVATIONS_ROUTE_NAMES)[number];

const observations: Handler = async (ctx, { req, res, url, params, identity, m }) => {
  const { roots, workObservations, flushObservations, readBody } = ctx;
  const { requireRole, wolfActorFor, ownerCaller } = ctx.gates;
      if (!WORK_ID.test(params.id)) throw new HubError("invalid_request", "malformed work item id");
      const item = loadWorkState(roots).get(params.id as never) as { assignee?: string } | undefined;
      if (!item) throw new HubError("not_found", `no work item ${params.id}`);
      if (m.name === "hubFlushWorkObservations") {
        ownerCaller(identity);
        return send(res, 200, await flushObservations(params.id));
      }
      if (m.name === "hubGetWorkObservations") return send(res, 200, await workObservations.read(params.id));
      // Post: the assignee wolf (its own token), or the operator. A wolf that is not the assignee is refused.
      const tokenActor = writeActor(req);
      const actor = wolfActorFor(tokenActor, url.searchParams.get("wolf") ?? undefined); // the wolf is named in the query: the body is the observations
      if (identity?.kind === "worker" || actor.kind === "wolf") {
        // Explicit worker gate (the /v1/work PATCH and Record handlers have none): the role on the item's workspace, then the assignee.
        requireRole(actor.id, String((item as { domain?: string }).domain ?? ""), "write-items", "push observations");
        if (item.assignee !== actor.id) throw new HubError("forbidden", `${params.id} is assigned to another wolf`, { code: NOT_ASSIGNEE });
      }
      const body = parseBody(PostWorkObservationsBodySchema, await readBody(req));
      const untagged = body.observations.filter((o) => o.work !== params.id).map((o) => o.id);
      if (untagged.length) throw new HubError("invalid_request", `observations must be tagged with ${params.id}`, { code: "untagged_observation", ids: untagged.slice(0, 20).join(",") });
      return send(res, 200, await workObservations.add(params.id, body.observations, body.pending));
};

export function createHubWorkObservationsRoutes(): Record<Name, Handler> {
  return {
    hubPostWorkObservations: observations,
    hubGetWorkObservations: observations,
    hubFlushWorkObservations: observations,
  };
}

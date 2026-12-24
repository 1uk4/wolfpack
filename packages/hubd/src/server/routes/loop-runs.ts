import { LoopRunResultBodySchema } from "@wolfpack/protocol";
import { WORK_ID } from "@wolfpack/work";
import { loadWorkState } from "@wolfpack/kb-store/client";
import { HubError } from "../errors.js";
import { writeActor } from "../actor.js";
import { parseBody, send } from "../http.js";
import { NOT_ASSIGNEE } from "../../services/work/work-writes.js";
import type { Handler } from "../router.js";

export const LOOP_RUN_ROUTE_NAMES = ["hubPostLoopRunResult"] as const;

/** A wolf reports how its loop run ended. Only the item's assignee (its own token), or the operator. */
const result: Handler = async (ctx, { req, res, url, params, identity }) => {
  if (!WORK_ID.test(params.id)) throw new HubError("invalid_request", "malformed work item id");
  const item = loadWorkState(ctx.roots).get(params.id as never) as { assignee?: string; domain?: string } | undefined;
  if (!item) throw new HubError("not_found", `no work item ${params.id}`);
  const actor = ctx.gates.wolfActorFor(writeActor(req), url.searchParams.get("wolf") ?? (req.headers["x-wolf"] as string | undefined));
  if (identity?.kind === "worker" || actor.kind === "wolf") {
    ctx.gates.requireRole(actor.id, String(item.domain ?? ""), "write-items", "report a loop run");
    if (item.assignee !== actor.id) throw new HubError("forbidden", "this item is assigned to another wolf", { code: NOT_ASSIGNEE });
  }
  const body = parseBody(LoopRunResultBodySchema, await ctx.readBody(req));
  if (!(await ctx.loopScheduler.onResult(params.id, params.runId, body)))
    throw new HubError("not_found", `no running run ${JSON.stringify(params.runId).slice(0, 60)} on ${params.id}`);
  return send(res, 200, { ok: true });
};

export function createHubLoopRunRoutes(): Record<(typeof LOOP_RUN_ROUTE_NAMES)[number], Handler> {
  return { hubPostLoopRunResult: result };
}

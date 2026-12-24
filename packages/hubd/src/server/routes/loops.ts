/** Loop owner actions (work-wolfpack-kb6NIjj): Run now and dismissing a loop's needs-you item. */
import { loadWorkState } from "@wolfpack/kb-store/client";
import { WORK_ID } from "@wolfpack/work";
import { HubError } from "../errors.js";
import { writeActor } from "../actor.js";
import { send } from "../http.js";
import type { Handler } from "../router.js";
import type { HubCtx } from "../context.js";

export const LOOPS_ROUTE_NAMES = ["hubPostLoopRunNow", "hubClearLoopAttention"] as const;

type LoopRow = { id: string };

const MSG_OWNER = "only the owner can do this from the console";

function loopItem(ctx: HubCtx, id: string): LoopRow {
  if (!WORK_ID.test(id)) throw new HubError("invalid_request", "malformed work item id");
  const it = loadWorkState(ctx.roots).get(id as never) as unknown as LoopRow | undefined;
  if (!it) throw new HubError("not_found", `no work item ${id}`);
  return it;
}
const ownerOnly = (req: Parameters<Handler>[1]["req"]): void => {
  if (writeActor(req).kind !== "operator") throw new HubError("forbidden", MSG_OWNER);
};

const handlers: Record<(typeof LOOPS_ROUTE_NAMES)[number], Handler> = {
  hubPostLoopRunNow: async (ctx, { req, res, params }) => {
    ownerOnly(req);
    loopItem(ctx, params.id);
    const r = await ctx.loopScheduler.runNow(params.id);
    if ("error" in r) {
      if (r.error === "already_running") throw new HubError("conflict", `${params.id} already has a run in flight`, { code: "already_running" });
      if (r.error === "not_found") throw new HubError("not_found", `no work item ${params.id}`);
      throw new HubError("invalid_request", `${params.id} is not a loop with a wolf assignee`);
    }
    return send(res, 200, r.run);
  },
  hubClearLoopAttention: async (ctx, { req, res, params }) => {
    ownerOnly(req);
    if (!WORK_ID.test(params.id)) throw new HubError("invalid_request", "malformed work item id");
    const cleared = await ctx.loopAttention.clear(params.id);
    if (cleared) ctx.bus.emitV1("needs-you.changed", {}, { kind: "system", id: "hub" });
    return send(res, 200, { cleared });
  },
};

export function createHubLoopsRoutes(): Record<(typeof LOOPS_ROUTE_NAMES)[number], Handler> {
  return handlers;
}

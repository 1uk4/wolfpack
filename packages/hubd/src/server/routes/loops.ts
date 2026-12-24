/** Loop owner actions (work-wolfpack-kb6NIjj): Run now and dismissing a loop's needs-you item. */
import { Cron } from "croner";
import { LoopDraftBodySchema, LoopDraftResponseSchema } from "@wolfpack/protocol";
import { loadWorkState } from "@wolfpack/kb-store/client";
import { WORK_ID } from "@wolfpack/work";
import { packTimezone } from "../../ports/pack-file.js";
import { HubError } from "../errors.js";
import { writeActor } from "../actor.js";
import { parseBody, send } from "../http.js";
import type { Handler } from "../router.js";
import type { HubCtx } from "../context.js";

export const LOOPS_ROUTE_NAMES = ["hubPostLoopRunNow", "hubClearLoopAttention", "hubPostLoopDraft"] as const;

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

/** The wolf drafts a loop on its machine (loop.draft); the hub only relays and checks the answer. Nothing is written. */
const draft: Handler = async (ctx, { req, res }) => {
  ownerOnly(req);
  const body = parseBody(LoopDraftBodySchema, await ctx.readBody(req));
  const wolf = (ctx.registry.list("wolves") as { name: string; host?: string; domains?: string[]; status?: string }[]).find(
    (w) => w.name === body.wolf && w.status !== "retired",
  );
  if (!wolf) throw new HubError("not_found", `no wolf ${body.wolf}`);
  if (!wolf.domains?.includes(body.domain)) throw new HubError("invalid_request", `${body.wolf} is not in domain ${body.domain}`);
  if (!wolf.host) throw new HubError("conflict", "wolf offline");
  const out = await ctx.commandHub.run(wolf.host, {
    kind: "loop.draft",
    args: {
      wolf: body.wolf,
      domain: body.domain,
      description: body.description,
      ...(body.current ? { current: body.current } : {}),
      timezone: packTimezone(ctx.dataDir),
    },
  });
  if (!out.body.ok) {
    if (out.body.code === "not_sent_offline") throw new HubError("conflict", "wolf offline");
    if (out.body.code === "not_sent_unsupported") throw new HubError("conflict", "update the wolf");
    if (out.body.code === "timeout") throw new HubError("machine_timeout", "the wolf took too long to draft the loop");
    throw new HubError("engine_error", (out.body.message ?? "the wolf could not draft the loop").slice(0, 200));
  }
  const parsed = LoopDraftResponseSchema.safeParse(out.body.data);
  let cronOk = parsed.success;
  if (parsed.success) {
    try {
      new Cron(parsed.data.repeat, { paused: true });
    } catch {
      cronOk = false;
    }
  }
  if (!parsed.success || !cronOk) throw new HubError("engine_error", "the wolf's draft was not a valid loop");
  return send(res, 200, parsed.data);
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
  hubPostLoopDraft: draft,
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

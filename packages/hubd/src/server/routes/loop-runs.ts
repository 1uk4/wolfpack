import { LoopRunResultBodySchema, type LoopListItem } from "@wolfpack/protocol";
import { WORK_ID } from "@wolfpack/work";
import { loadWorkState, promptSectionText, resolveWorkItem } from "@wolfpack/kb-store/client";
import { HubError } from "../errors.js";
import { writeActor } from "../actor.js";
import { parseBody, send } from "../http.js";
import { NOT_ASSIGNEE } from "../../services/work/work-writes.js";
import { capMinutes, nextOccurrence } from "../../services/loops/loop-scheduler.js";
import type { Handler } from "../router.js";

export const LOOP_RUN_ROUTE_NAMES = ["hubPostLoopRunResult", "hubListLoops", "hubListLoopRuns"] as const;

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

/** Every loop the caller may read, with what the Loops view shows. */
const list: Handler = async (ctx, { res, url, identity }) => {
  const domain = url.searchParams.get("domain");
  const enabled = url.searchParams.get("enabled");
  if (enabled !== null && enabled !== "0" && enabled !== "1") throw new HubError("invalid_request", "enabled must be 0 or 1");
  if (domain) ctx.requireKbDomain(identity, domain);
  const readable = new Set(domain ? [domain] : ctx.readableKbDomains(identity));
  const now = ctx.now();
  const tz = ctx.loopTimezone();
  const items: LoopListItem[] = [];
  for (const it of loadWorkState(ctx.roots).values()) {
    const loop = it.loop;
    if (!loop || !readable.has(String(it.domain))) continue;
    if (enabled !== null && loop.enabled !== (enabled === "1")) continue;
    let next: number | undefined;
    if (loop.enabled) {
      // The scheduler fires an enabled loop only at its item's `scheduledFor`, then advances it by the cron. A slot already past is
      // not shown: it is either about to fire (next tick) or missed, and the next cron occurrence follows.
      const sched = it.scheduledFor ? Date.parse(it.scheduledFor) : Number.NaN;
      if (Number.isFinite(sched)) next = sched >= now ? sched : nextOccurrence(loop.repeat, tz, now);
    }
    const current = ctx.loopRuns.current(it.id);
    items.push({
      id: it.id,
      title: it.title,
      domain: String(it.domain),
      wolf: it.assignee ?? null,
      loop,
      capMinutes: capMinutes(it),
      prompt: promptSectionText(resolveWorkItem(ctx.roots, String(it.domain), it.id)?.body ?? ""),
      nextRunAt: next === undefined ? null : new Date(next).toISOString(),
      ...(current ? { current } : {}),
      runs7d: ctx.loopRuns.recent7d(it.id, now),
    });
  }
  return send(res, 200, { timezone: tz, items, next: null });
};

/** The run history of one loop, newest first. */
const runs: Handler = async (ctx, { res, url, params, identity }) => {
  if (!WORK_ID.test(params.id)) throw new HubError("invalid_request", "malformed work item id");
  const item = loadWorkState(ctx.roots).get(params.id as never);
  if (!item?.loop) throw new HubError("not_found", `no loop on ${params.id}`);
  // readableDomains, not requireKbDomain: this route 404s like GET /v1/work/:id; the list route 403s like GET /v1/work?domain=.
  const readable = ctx.readableDomains(identity!);
  if (readable && !readable.has(String(item.domain))) throw new HubError("not_found", `no loop on ${params.id}`); // same as GET /v1/work/:id: a foreign domain looks absent
  const raw = url.searchParams.get("limit");
  if (raw !== null && (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 60)) throw new HubError("invalid_request", "limit must be 1 to 60");
  return send(res, 200, { items: ctx.loopRuns.list(params.id, raw === null ? 60 : Number(raw)), next: null });
};

export function createHubLoopRunRoutes(): Record<(typeof LOOP_RUN_ROUTE_NAMES)[number], Handler> {
  return { hubPostLoopRunResult: result, hubListLoops: list, hubListLoopRuns: runs };
}

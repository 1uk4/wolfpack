import { HubError } from "../errors.js";
import { LIMITS_BODY_LIMIT, USAGE_BODY_LIMIT, parseBody, readJson, send } from "../http.js";
import { ACTIVITY_BODY_LIMIT } from "../../services/activity/ingest.js";
import { ActivityHistoryQuerySchema, UsageQuerySchema, UsageStatsQuerySchema, UsageSummaryBodySchema, LimitsPostBodySchema } from "@wolfpack/protocol";
import { loadMergedWorkStateAsync } from "../../services/work/work-reads.js";
import type { Handler } from "../router.js";

export const ACTIVITY_ROUTE_NAMES = [
  "hubActivityIngest",
  "hubUsage",
  "hubUsageStats",
  "hubUsagePost",
  "hubLimits",
  "hubLimitsPost",
  "hubActivityHistory",
  "hubActivityStats",
  "hubActivityPresence",
] as const;
type Name = (typeof ACTIVITY_ROUTE_NAMES)[number];

export function createHubActivityRoutes(): Record<Name, Handler> {
  return {
    hubActivityIngest: async (ctx, { req, res, identity, tokenId }) => {
      const { opts, activityIngestFn } = ctx;
      const body = await readJson(req, { maxBytes: ACTIVITY_BODY_LIMIT, timeoutMs: opts.bodyTimeoutMs ?? 10_000 });
      if (!identity?.tokenId) throw new Error("invariant: an authenticated identity always carries its token id"); // a logged 500, never a shared bucket
      if (identity.scope.kind === "wolf") throw new HubError("forbidden", "a wolf token cannot report presence as its machine");
      const who = { tokenId: identity.tokenId, hostId: identity.hostId, worker: identity.kind === "worker" };
      return send(res, 202, activityIngestFn(who, body));
    },
    hubUsage: async (ctx, { res, url, identity }) => {
      const { usage } = ctx;
      const { deviceCaller } = ctx.gates;
      if (identity?.kind !== "worker") deviceCaller(identity); // owner, device and wolf tokens (the dispatch scope check refuses a machine token)
      const q = parseBody(UsageQuerySchema, Object.fromEntries(url.searchParams));
      const { limit, cursor, ...filters } = q;
      return send(res, 200, await usage.list(filters, limit, cursor));
    },
    hubUsageStats: async (ctx, { res, url, identity }) => {
      const { usage, roots, readableKbDomains } = ctx;
      const { deviceCaller } = ctx.gates;
      if (identity?.kind !== "worker") deviceCaller(identity);
      const q = parseBody(UsageStatsQuerySchema, Object.fromEntries(url.searchParams));
      const readable = new Set(readableKbDomains(identity));
      return send(res, 200, await usage.stats(q, async (domain) => (readable.has(domain) ? loadMergedWorkStateAsync(roots, domain) : new Map())));
    },
    hubUsagePost: async (ctx, { req, res, identity }) => {
      const { opts, usage, bus } = ctx;
      const { deviceCaller } = ctx.gates;
      // Deny before the body is read: only device tokens, or a worker token that carries a machine id.
      if (identity?.kind === "worker" ? !identity.hostId : identity?.kind !== "console" && identity?.kind !== "browser")
        throw new HubError("forbidden", "this token cannot post usage summaries");
      const body = parseBody(UsageSummaryBodySchema, await readJson(req, { maxBytes: USAGE_BODY_LIMIT, timeoutMs: opts.bodyTimeoutMs ?? 10_000 }));
      // Owner and device tokens may post for any machine; a machine (worker) token only for its own host id.
      if (identity?.kind === "worker") {
        if (!identity.hostId || identity.hostId !== body.machine) throw new HubError("forbidden", "a machine token can post only its own machine summary");
      } else deviceCaller(identity);
      const ack = await usage.post(body);
      bus.emit({ type: "usage.summary", day: body.day, machine: body.machine, rows: ack.rows });
      return send(res, 200, ack);
    },
    hubLimits: async (ctx, { res, identity }) => {
      const { opts, limits } = ctx;
      const { deviceCaller } = ctx.gates;
      if (identity?.kind !== "worker") deviceCaller(identity);
      return send(res, 200, await limits.view((opts.now ?? Date.now)()));
    },
    hubLimitsPost: async (ctx, { req, res, identity }) => {
      const { opts, limits } = ctx;
      const body = parseBody(LimitsPostBodySchema, await readJson(req, { maxBytes: LIMITS_BODY_LIMIT, timeoutMs: opts.bodyTimeoutMs ?? 10_000 }));
      if (identity?.hostId !== body.machine) throw new HubError("forbidden", "a machine token can post only its own machine readings");
      return send(res, 200, await limits.post(body, (opts.now ?? Date.now)()));
    },
    hubActivityHistory: async (ctx, { res, url, identity }) => {
      const { activityHistory, readableKbDomains } = ctx;
      // Owner and device tokens see everything; a worker token only the workspaces (= KB domains) its host subscribes to. A workspace it cannot read answers like a missing one.
      const q = parseBody(ActivityHistoryQuerySchema, Object.fromEntries(url.searchParams));
      const readable = identity?.kind === "worker" ? new Set(readableKbDomains(identity)) : undefined;
      const workspaces = q.workspace === undefined ? readable : new Set(!readable || readable.has(q.workspace) ? [q.workspace] : []);
      const page = activityHistory.read({
        ...(workspaces ? { workspaces } : {}),
        ...(q.verb ? { verb: q.verb } : {}),
        ...(q.actor ? { actor: q.actor } : {}),
        ...(q.targetId ? { target: { id: q.targetId, ...(q.targetKind ? { kind: q.targetKind } : {}) } } : {}),
        ...(q.since !== undefined ? { since: q.since } : {}),
        ...(q.until !== undefined ? { until: q.until } : {}),
        ...(q.limit !== undefined ? { limit: q.limit } : {}),
        ...(q.cursor ? { cursor: q.cursor } : {}),
      });
      return send(res, 200, { items: page.rows, next: page.nextCursor ?? null }); // {items, next}: decision 0106
    },
    hubActivityStats: async (ctx, { res, identity }) => {
      const { opts, activityStats, activityStore, packOf } = ctx;
      const { deviceCaller } = ctx.gates;
      if (identity?.kind !== "worker") deviceCaller(identity); // owner, device and wolf tokens (the dispatch scope check refuses a machine token)
      return send(res, 200, { ...activityStats.snapshot(packOf(identity!), (opts.now ?? Date.now)()), ledgerBytes: activityStore.sizeBytes() });
    },
    hubActivityPresence: async (ctx, { res, identity }) => {
      const { opts, actorPresence, packOf } = ctx;
      const { deviceCaller } = ctx.gates;
      deviceCaller(identity); // device or owner tokens only (403 for a worker token)
      let snap;
      try {
        snap = actorPresence.snapshot(packOf(identity!));
      } catch (e) {
        console.error("hubd: presence snapshot failed:", (e as Error).message);
        snap = { v: 1, pack: packOf(identity!), at: (opts.now ?? Date.now)(), wolves: [], threads: [], subagents: [], owner: [] };
      }
      return send(res, 200, snap);
    },
  };
}

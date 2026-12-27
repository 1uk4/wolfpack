import { HubError } from "../errors.js";
import { writeActor } from "../actor.js";
import { V1_BY_KEY, WORK_BODY_LIMIT, parseBody, readJson, send } from "../http.js";
import { ContributionError, readJsonObject, storeContribution } from "../../services/contributions/contributions.js";
import { ContributionCheckBodySchema, ContributionReceiptsQuerySchema } from "@wolfpack/protocol";
import { curatedTopics, receiptsPage, unchangedItems } from "../../services/kb/crawl-endpoints.js";
import type { Handler } from "../router.js";

export const CONTRIBUTIONS_ROUTE_NAMES = ["submitContribution", "hubContributionReceipts", "hubContributions", "hubContributionCheck"] as const;
type Name = (typeof CONTRIBUTIONS_ROUTE_NAMES)[number];

export function createHubContributionsRoutes(): Record<Name, Handler> {
  return {
    submitContribution: async (ctx, { req, res }) => {
      const { opts, inboxRoot, domainsOf, roleRefusal, requireKnowledge } = ctx;
      const { wolfActorFor } = ctx.gates;
      const tokenActor = writeActor(req);
      requireKnowledge("contribution");
      try {
        const submitted = await readJsonObject(req, res);
        const named = typeof submitted.json.from === "string" ? submitted.json.from : undefined;
        const stored = storeContribution(
          opts.dataDir,
          wolfActorFor(tokenActor, named),
          submitted,
          inboxRoot,
          (() => {
            const a = wolfActorFor(tokenActor, named);
            return a.kind === "wolf" ? domainsOf(a.id) : undefined; // an operator may submit for any lane
          })(),
          roleRefusal,
        );
        return send(res, stored.duplicate ? 200 : 201, stored);
      } catch (e) {
        if (e instanceof ContributionError) throw new HubError(e.code, e.message, e.details);
        throw e;
      }
    },
    hubContributionReceipts: async (ctx, { req, res, url }) => {
      const { opts, inboxRoot, roots } = ctx;
      const { receiptWolf } = ctx.gates;
      const wolf = receiptWolf(req, url);
      const q = parseBody(ContributionReceiptsQuerySchema, Object.fromEntries(url.searchParams));
      const page = await receiptsPage(
        roots,
        opts.dataDir,
        wolf,
        { ...(q.limit !== undefined ? { limit: q.limit } : {}), ...(q.cursor !== undefined ? { cursor: q.cursor } : {}) },
        inboxRoot,
      );
      // `curated` (a synchronous scan of the whole handled directory) is for old readers and rides the first page only.
      return send(res, 200, { ...(q.cursor === undefined ? { curated: curatedTopics(opts.dataDir, wolf, inboxRoot) } : {}), ...page });
    },
    hubContributions: async (ctx, { req, res, url }) => {
      const { opts, inboxRoot, roots } = ctx;
      const { receiptWolf } = ctx.gates;
      const wolf = receiptWolf(req, url);
      const q = parseBody(V1_BY_KEY.get("GET /v1/contributions")!.query as never, Object.fromEntries(url.searchParams)) as {
        limit: number;
        cursor?: string;
        workspace?: string;
      };
      // A `workspace` filter applies after paging, so a page can come back short. Scan at most limit*4 receipts per call (the scan is synchronous disk work): a short page with a `next` cursor means "ask again".
      const items: { id: string; workspace?: string }[] = [];
      let scanned = 0;
      let cursor = q.cursor;
      let next: string | null = null;
      const budget = q.limit * 4;
      while (items.length < q.limit && scanned < budget) {
        const page = await receiptsPage(
          roots,
          opts.dataDir,
          wolf,
          { limit: Math.min(q.limit, budget - scanned), ...(cursor !== undefined ? { cursor } : {}) },
          inboxRoot,
        );
        scanned += page.receipts.length;
        for (const r of page.receipts)
          if (!q.workspace || r.workspace === q.workspace) items.push({ id: r.id, ...(r.workspace !== undefined ? { workspace: r.workspace } : {}) });
        next = page.next ?? null;
        if (next === null) break;
        cursor = next;
      }
      if (items.length > q.limit) {
        items.length = q.limit;
        next = items[q.limit - 1]!.id;
      } // a receipt id is its own paging cursor
      return send(res, 200, { items, next });
    },
    hubContributionCheck: async (ctx, { req, res, url }) => {
      const { opts, inboxRoot } = ctx;
      const { receiptWolf } = ctx.gates;
      const wolf = receiptWolf(req, url);
      const body = parseBody(ContributionCheckBodySchema, await readJson(req, { maxBytes: WORK_BODY_LIMIT, timeoutMs: opts.bodyTimeoutMs ?? 10_000 }));
      return send(res, 200, { unchanged: unchangedItems(opts.dataDir, wolf, body.items, inboxRoot) });
    },
  };
}

import { parseBody, readJson, send } from "../http.js";
import { HubError } from "../errors.js";
import { writeActor } from "../actor.js";
import { KbRetireRequestSchema, MaintenanceKbRetireBodySchema, MaintenanceRebuildBodySchema, RebuildApplyRequestSchema, RebuildFlagsSchema, RebuildPreviewRequestSchema, RebuildRestoreRequestSchema } from "@wolfpack/protocol";
import type { Handler } from "../router.js";

export const REBUILD_ROUTE_NAMES = ["hubKbActivity", "hubMaintenanceKbRetire", "hubMaintenanceRebuild", "hubKbRebuildPreview", "hubKbRebuildApply", "hubKbRebuildRestore", "hubKbRebuildList"] as const;
type Name = (typeof REBUILD_ROUTE_NAMES)[number];

export function createHubRebuildRoutes(): Record<Name, Handler> {
  return {
    hubKbActivity: async (ctx, { res, url }) => {
      const { kbActivity } = ctx;
          // the dispatch scope check (ROUTE_SCOPES) admits owner, device and wolf tokens only
          const q = url.searchParams;
          // `cursor` is the v1 page query's name for the decisions cursor (`before`, kept for older callers).
          return send(res, 200, await kbActivity!.readAsync({ since: q.get("since"), before: q.get("cursor") ?? q.get("before"), limit: q.get("limit"), domain: q.get("domain") }));
    },
    hubMaintenanceKbRetire: async (ctx, { req, res }) => {
      const { opts, kbManage } = ctx;
          // The live-hub form of `wolfpack hub kb-retire` (decision 0003): the owner retire route's preview, then (unless dry-run) its confirm with the preview's hashes.
          writeActor(req, { ownerOnly: true });
          const body = parseBody(MaintenanceKbRetireBodySchema, await readJson(req, { maxBytes: 64 * 1024, timeoutMs: opts.bodyTimeoutMs ?? 10_000 }));
          if (!kbManage) throw new HubError("kb_unavailable", "kb retire needs the KB manager, which is not running");
          const actor = writeActor(req);
          const base = { ids: body.ids, reason: "kb-retire", ...(body.force ? { force: true } : {}) };
          const pv = await kbManage!.retire(actor, parseBody(KbRetireRequestSchema, base));
          if (body.dryRun) return send(res, 200, pv);
          const expect = Object.fromEntries(pv.entries.map((e) => [e.id, e.hash as string]));
          return send(res, 200, await kbManage!.retire(actor, parseBody(KbRetireRequestSchema, { ...base, confirm: true, expect })));
    },
    hubMaintenanceRebuild: async (ctx, { req, res }) => {
      const { opts, rebuild } = ctx;
          // The live-hub form of `wolfpack hub rebuild <sub>` (decision 0003): wraps the /v1/admin/kb/rebuild/* service calls.
          writeActor(req, { ownerOnly: true });
          const body = parseBody(MaintenanceRebuildBodySchema, await readJson(req, { maxBytes: 64 * 1024, timeoutMs: opts.bodyTimeoutMs ?? 10_000 }));
          if (!rebuild) throw new HubError("kb_unavailable", "rebuild needs the hub curator, which is off");
          if (body.sub === "ls") return send(res, 200, rebuild.list());
          if (body.sub === "apply") return send(res, 200, await rebuild!.apply(body.plan!, undefined));
          if (body.sub === "restore") return send(res, 200, await rebuild!.restore(body.domain!, body.stamp!));
          const started = rebuild!.preview(body.domain!, body.flags ?? RebuildFlagsSchema.parse({}));
          if (!body.wait) return send(res, 202, started);
          const deadline = Date.now() + (opts.rebuildWaitMs ?? 600_000);
          let gone = false;
          res.once("close", () => (gone = true));
          for (;;) {
            const job = rebuild!.list().jobs.find((j) => j.jobId === started.jobId);
            if (!job) throw new HubError("not_found", `rebuild job ${started.jobId} is gone; run rebuild ls`);
            if (job.state !== "running") return send(res, 200, { jobId: job.jobId, state: job.state, ...(job.planId ? { planId: job.planId } : {}), ...(job.error ? { error: job.error } : {}) });
            if (gone) return;
            if (Date.now() >= deadline) return send(res, 202, { jobId: job.jobId, state: "running", status: "running" });
            await new Promise((r) => setTimeout(r, 100));
          }
    },
    hubKbRebuildPreview: async (ctx, { req, res }) => {
      const { opts, rebuild } = ctx;
          writeActor(req, { ownerOnly: true });
          const body = parseBody(RebuildPreviewRequestSchema, await readJson(req, { maxBytes: 64 * 1024, timeoutMs: opts.bodyTimeoutMs ?? 10_000 }));
          return send(res, 202, rebuild!.preview(body.domain, body.flags));
    },
    hubKbRebuildApply: async (ctx, { req, res }) => {
      const { opts, rebuild } = ctx;
          writeActor(req, { ownerOnly: true });
          const body = parseBody(RebuildApplyRequestSchema, await readJson(req, { maxBytes: 64 * 1024, timeoutMs: opts.bodyTimeoutMs ?? 10_000 }));
          return send(res, 200, await rebuild!.apply(body.planId, body.expectFlags));
    },
    hubKbRebuildRestore: async (ctx, { req, res }) => {
      const { opts, rebuild } = ctx;
          writeActor(req, { ownerOnly: true });
          const body = parseBody(RebuildRestoreRequestSchema, await readJson(req, { maxBytes: 64 * 1024, timeoutMs: opts.bodyTimeoutMs ?? 10_000 }));
          return send(res, 200, await rebuild!.restore(body.domain, body.stamp));
    },
    hubKbRebuildList: async (ctx, { req, res }) => {
      const { rebuild } = ctx;
          writeActor(req, { ownerOnly: true });
          return send(res, 200, rebuild!.list());
    },
  };
}

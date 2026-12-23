import { HubError, requestForbidden } from "../errors.js";
import { writeActor } from "../actor.js";
import { send, parseBody } from "../http.js";
import { graduateItem } from "../../services/work/work-writes.js";
import { WORK_ID } from "@wolfpack/work";
import { gateAssignee, gateRole } from "../../services/work/work-write-gate.js";
import { loadWorkState } from "@wolfpack/kb-store/client";
import {
  DEFAULT_WORKSPACE_SHAPE,
  GraduationConfirmBodySchema,
  GraduationPreviewBodySchema,
  type GraduationResult,
  DirectGraduateBodySchema,
} from "@wolfpack/protocol";
import { readWorkspaceShape } from "../../services/workspaces/workspace-shapes.js";
import { dropRecordArchive } from "../../services/work/record-archive.js";
import type { Handler } from "../router.js";

export const GRADUATION_ROUTE_NAMES = [
  "hubGraduateWork",
  "hubPreviewGraduation",
  "hubGraduationStatus",
  "hubGraduationObservations",
  "hubConfirmGraduation",
  "hubGraduateWorkNow",
  "hubGraduateDirect",
] as const;
type Name = (typeof GRADUATION_ROUTE_NAMES)[number];

const graduationJob: Handler = async (ctx, { req, res, url, params, identity, m }) => {
  const { roots, writeWork, itemDomain, approvals, graduationJobs, announceGraduated, requireKnowledge, bus, readBody } = ctx;
  const { requireRole, wolfActorFor, ownerCaller } = ctx.gates;
  if (!WORK_ID.test(params.id)) throw new HubError("invalid_request", "malformed work item id");
  const item = loadWorkState(roots).get(params.id as never) as { assignee?: string; domain?: string } | undefined;
  if (!item) throw new HubError("not_found", `no work item ${params.id}`);
  const worker = identity?.kind === "worker";
  if (m.name === "hubGraduateWorkNow") {
    if (worker) throw requestForbidden("only the owner can graduate a work item directly");
    ownerCaller(identity);
  }
  const tokenActor = writeActor(req);
  const actor = worker ? wolfActorFor(tokenActor, url.searchParams.get("wolf") ?? undefined) : tokenActor;
  const mutating = m.name !== "hubGraduationStatus" && m.name !== "hubGraduationObservations";
  // Only a wolf (checked below) or an owner device may start or confirm a graduation: a paired non-owner device is neither.
  if (!worker && mutating) ownerCaller(identity);
  if (worker && mutating) {
    requireRole(actor.id, String(item.domain ?? ""), "write-items", "graduate");
    if (item.assignee !== actor.id)
      throw new HubError("forbidden", `${params.id} is assigned to ${String(item.assignee ?? "nobody")}; only that wolf or the owner can graduate it`);
  }
  if (m.name === "hubGraduationStatus") return send(res, 200, await graduationJobs.status(params.id));
  if (m.name === "hubGraduationObservations") return send(res, 200, await graduationJobs.observations(params.id));
  requireKnowledge("graduation");
  if (m.name === "hubPreviewGraduation") {
    const body = parseBody(GraduationPreviewBodySchema, await readBody(req).catch(() => ({})));
    return send(res, 202, await graduationJobs.start(params.id, body));
  }
  const token = m.name === "hubConfirmGraduation" ? parseBody(GraduationConfirmBodySchema, await readBody(req)).token : undefined;
  const { jobId, preview, tidy, resume } = await graduationJobs.take(params.id, token);
  try {
    const domain = String(item.domain ?? "");
    const gates = (await readWorkspaceShape(ctx.dataDir, domain).catch(() => undefined))?.gates ?? DEFAULT_WORKSPACE_SHAPE.gates;
    const direct = !worker || gates.graduate === "none"; // a non-worker caller passed ownerCaller above
    let result: GraduationResult;
    if (direct || resume) {
      const by = { actor: actor.id, device: identity?.tokenId ?? "unknown" };
      const body = {
        contributions: preview.contributions,
        ...(preview.summary ? { summary: preview.summary } : {}),
        via: "work" as const,
        wolf: String(item.assignee ?? "") || actor.id,
      };
      const staged = await approvals.stageDirect(params.id, body, actor.id);
      let written: Awaited<ReturnType<typeof writeWork<ReturnType<typeof approvals.graduateDirect>>>>;
      try {
        written = await writeWork(actor, () => approvals.graduateDirect(params.id, body, by, actor.id, tidy, staged));
      } finally {
        staged?.discard();
      }
      const { done, closed } = written;
      for (const c of closed) {
        bus.emit({ type: "work-request-changed", requestId: c.id, itemId: c.workId, kind: c.kind, status: c.status });
        bus.requestDecided(c, done.domain);
      }
      bus.emit({ type: "work-graduated", itemId: params.id, domain: done.domain, via: done.via });
      announceGraduated(
        params.id,
        preview.contributions.map((c) => c.id),
        done.domain,
      );
      result = {
        graduated: true,
        entries: preview.contributions.map((c) => c.id),
        archived: preview.archive.map((a) => a.id),
        lateFolded: 0,
        unbound: 0,
        closedThreads: [],
      };
    } else {
      const made = await writeWork(actor, () =>
        approvals.create(
          params.id,
          {
            kind: "graduate",
            preview: {
              contributions: preview.contributions,
              ...(preview.summary ? { summary: preview.summary } : {}),
              previewId: jobId,
              ...(tidy ? { tidy } : {}),
            },
          } as never,
          { wolf: actor.id },
        ),
      );
      bus.emit({ type: "work-request-changed", requestId: made.id, itemId: made.workId, kind: made.kind, status: "pending" });
      bus.requestFiled(made, itemDomain(made.workId));
      result = { graduated: false, requestId: made.id, status: "filed", entries: [], archived: [], lateFolded: 0, unbound: 0, closedThreads: [] };
    }
    await graduationJobs.finish(params.id, jobId, result);
  } catch (e) {
    const now = loadWorkState(roots).get(params.id as never) as { graduated?: unknown; archived?: unknown } | undefined;
    if (now?.graduated && now.archived !== true)
      await graduationJobs
        .markArchivePending(params.id, jobId, preview, tidy)
        .catch((e2: unknown) =>
          console.warn(`[hubd] graduation ${params.id}: could not record the pending archive: ${e2 instanceof Error ? e2.message : String(e2)}`),
        );
    else if (now?.graduated && now.archived === true) await graduationJobs.clear(params.id).catch(() => undefined);
    graduationJobs.release(params.id);
    throw e;
  }
  return send(res, 200, await graduationJobs.status(params.id));
};

export function createHubGraduationRoutes(): Record<Name, Handler> {
  return {
    hubGraduateWork: async (ctx, { req, res, params, identity }) => {
      const { roots, registry, writeWork, requireKnowledge } = ctx;
      const { wolfActorFor, ownerCaller } = ctx.gates;
      const tokenActor = writeActor(req);
      requireKnowledge("graduation");
      if (!WORK_ID.test(params.id)) throw new HubError("invalid_request", "malformed work item id");
      let actor = tokenActor;
      if (identity?.kind === "worker") {
        // The old proxy's gate: write-items role and the assignee, and the workspace gate must be none (owner means file a request).
        const named = req.headers["x-wolf"];
        actor = wolfActorFor(tokenActor, typeof named === "string" ? named : undefined);
        const target = loadWorkState(roots).get(params.id as never);
        if (target) {
          gateRole(registry.rolesOf(actor.id), actor.id, target.domain, "write-items");
          gateAssignee(target, actor.id, [{ op: "stage", to: "shipped" }]);
          const gates = (await readWorkspaceShape(ctx.dataDir, String(target.domain)).catch(() => undefined))?.gates ?? DEFAULT_WORKSPACE_SHAPE.gates;
          if (gates.graduate !== "none")
            throw requestForbidden("this workspace needs the owner to approve this; file an approval request (POST /v1/work/:id/requests) instead");
        }
      } else ownerCaller(identity);
      // The confirm graduates from the hub-side preview, which read the Record archive (graduationDistillInput runs in hubd), so it is consumed now.
      const item = await writeWork(actor, () => {
        const it = graduateItem(roots, params.id);
        dropRecordArchive(roots, params.id);
        return it;
      });
      return send(res, 200, { item });
    },
    hubPreviewGraduation: graduationJob,
    hubGraduationStatus: graduationJob,
    hubGraduationObservations: graduationJob,
    hubConfirmGraduation: graduationJob,
    hubGraduateWorkNow: graduationJob,
    hubGraduateDirect: async (ctx, { req, res, params, identity }) => {
      const { writeWork, approvals, graduationJobs, announceGraduated, requireKnowledge, bus, readBody } = ctx;
      const { ownerCaller } = ctx.gates;
      // Explicit even though ownerCaller refuses a worker too: this keeps the `request_forbidden` code (and its message) that a wolf
      // sees on every owner-only work route; ownerCaller alone answers with a different code.
      if (identity?.kind === "worker") throw requestForbidden("only the owner can graduate a work item directly");
      ownerCaller(identity);
      const actor = writeActor(req);
      requireKnowledge("graduation");
      if (!WORK_ID.test(params.id)) throw new HubError("invalid_request", "malformed work item id");
      const body = parseBody(DirectGraduateBodySchema, await readBody(req));
      const by = { actor: actor.id, device: identity?.tokenId ?? "unknown" };
      const staged = await approvals.stageDirect(params.id, body, actor.id);
      let written: Awaited<ReturnType<typeof writeWork<ReturnType<typeof approvals.graduateDirect>>>>;
      try {
        written = await writeWork(actor, () => approvals.graduateDirect(params.id, body, by, actor.id, undefined, staged));
      } finally {
        staged?.discard();
      }
      const { done, closed } = written;
      await graduationJobs.clear(params.id).catch(() => undefined);
      for (const c of closed) {
        bus.emit({ type: "work-request-changed", requestId: c.id, itemId: c.workId, kind: c.kind, status: c.status });
        bus.requestDecided(c, done.domain);
      }
      bus.emit({ type: "work-graduated", itemId: params.id, domain: done.domain, via: done.via });
      announceGraduated(
        params.id,
        body.contributions.map((c) => c.id),
        done.domain,
      );
      return send(res, 200, done);
    },
  };
}

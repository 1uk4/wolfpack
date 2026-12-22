import { HubError, requestForbidden } from "../errors.js";
import { writeActor } from "../actor.js";
import { parseBody, send, checkV1Body } from "../http.js";
import { WORK_ID } from "@wolfpack/work";
import { loadWorkState } from "@wolfpack/kb-store/client";
import { CreateApprovalRequestBodySchema, DecideRequestsBodySchema } from "@wolfpack/protocol";
import type { Handler } from "../router.js";

export const APPROVALS_ROUTE_NAMES = ["hubCreateApproval", "hubListApprovals", "hubGetApproval", "hubDecideApprovals", "hubApproveApproval", "hubRejectApproval"] as const;
type Name = (typeof APPROVALS_ROUTE_NAMES)[number];

const decideOne: Handler = async (ctx, { req, res, params, identity, m }) => {
  const { writeWork, announceRequestDecided, decideRequestOnce, readBody } = ctx;
  const { ownerCaller } = ctx.gates;
      // Owner-only by owner decision (3 Dec, decision 0027): no wolf role decides a request; the `approve` permission is not consulted here.
      if (identity?.kind === "worker") throw requestForbidden("only the owner can decide an approval request");
      ownerCaller(identity);
      let reason: string | undefined;
      if (m.name === "hubRejectApproval") {
        const raw = await readBody(req);
        checkV1Body("POST", "/v1/work/requests/:rid/reject", raw); // the body is `{reason?}` and nothing else
        const r = (raw as { reason?: unknown } | null)?.reason;
        if (typeof r === "string" && r.trim() !== "") reason = r;
      }
      const actor = writeActor(req);
      const by = { actor: actor.id, device: identity?.tokenId ?? "unknown" };
      const approve = m.name === "hubApproveApproval";
      const staged = approve ? await ctx.approvals.stageRequest(params.rid) : undefined;
      let done: Awaited<ReturnType<typeof decideRequestOnce>>;
      try { done = await writeWork(actor, () => decideRequestOnce(params.rid, approve ? "approve" : "reject", by, reason, staged)); } finally { staged?.discard(); }
      await announceRequestDecided(done);
      return send(res, 200, { request: done });
};

export function createHubApprovalsRoutes(): Record<Name, Handler> {
  return {
    hubCreateApproval: async (ctx, { req, res, params, identity }) => {
      const { roots, writeWork, itemDomain, approvals, bus, readBody } = ctx;
      const { requireRole, wolfActorFor } = ctx.gates;
          const tokenActor = writeActor(req);
          if (!WORK_ID.test(params.id)) throw new HubError("invalid_request", "malformed work item id");
          const body = parseBody(CreateApprovalRequestBodySchema, await readBody(req));
          const actor = wolfActorFor(tokenActor, body.wolf);
          const worker = identity?.kind === "worker";
          const made = await writeWork(actor, () => {
            if (worker) {
              const item = loadWorkState(roots).get(params.id as never);
              if (item) requireRole(actor.id, String(item.domain), "write-items", "file an approval request");
              if (item && String(item.assignee ?? "") !== actor.id) throw new HubError("forbidden", `assigned to ${String(item.assignee ?? "nobody")}; only that wolf or the owner can ask for this`);
            }
            // `preview.tidy` is the hub's own (the preview job holds it): a filed request never brings one.
            const { tidy: _drop, ...previewRest } = body.preview ?? ({} as { tidy?: unknown });
            return approvals.create(params.id, body.preview ? { ...body, preview: previewRest as never } : body, { wolf: body.wolf ?? actor.id, ...(body.thread ? { thread: body.thread } : {}) });
          });
          bus.emit({ type: "work-request-changed", requestId: made.id, itemId: made.workId, kind: made.kind, status: "pending" });
          bus.requestFiled(made, itemDomain(made.workId));
          return send(res, 201, { request: made });
    },
    hubListApprovals: async (ctx, { res, url, identity }) => {
      const { approvals } = ctx;
          if (identity?.kind === "worker") throw requestForbidden("a worker token can only file approval requests");
          const status = url.searchParams.get("status") ?? "pending";
          if (!["pending", "approved", "rejected"].includes(status)) throw new HubError("invalid_request", "status must be pending, approved or rejected");
          return send(res, 200, { requests: approvals.list({ status, workId: url.searchParams.get("workId") ?? undefined }) });
    },
    hubGetApproval: async (ctx, { res, params, identity }) => {
      const { registry, approvals } = ctx;
          const r = approvals.get(params.rid);
          if (identity?.kind === "worker" && !(registry.list("wolves") as { name: string; host?: string }[]).some((w) => w.name === r.requestedBy.wolf && w.host === identity.hostId)) throw requestForbidden("not your request");
          return send(res, 200, { request: r });
    },
    hubDecideApprovals: async (ctx, { req, res, identity }) => {
      const { writeWork, announceRequestDecided, decideRequestOnce, readBody } = ctx;
      const { ownerCaller } = ctx.gates;
          if (identity?.kind === "worker") throw requestForbidden("only the owner can decide an approval request");
          ownerCaller(identity);
          const { decisions } = parseBody(DecideRequestsBodySchema, await readBody(req));
          const actor = writeActor(req);
          const by = { actor: actor.id, device: identity?.tokenId ?? "unknown" };
          // One writeWork for the batch; each id has its own try/catch so one failure never aborts the rest.
          const seen = new Set<string>(); // the first occurrence of an id wins
          const outcomes = await writeWork(actor, () => decisions.map((d) => {
            if (seen.has(d.id)) return { id: d.id, ok: false as const, error: { code: "invalid_request", message: "duplicate in batch" } };
            seen.add(d.id);
            try { return { id: d.id, ok: true as const, request: decideRequestOnce(d.id, d.action, by, d.reason) }; }
            catch (e) { return { id: d.id, ok: false as const, error: { code: e instanceof HubError ? e.code : "internal", message: e instanceof Error ? e.message : String(e) } }; }
          }));
          for (const o of outcomes) {
            if (!o.ok) continue;
            try { await announceRequestDecided(o.request); }
            catch (e) { console.warn(`[hubd] announce of decided request ${o.id} failed: ${e instanceof Error ? e.message : String(e)}`); }
          }
          return send(res, 200, { results: outcomes });
    },
    hubApproveApproval: decideOne,
    hubRejectApproval: decideOne,
  };
}

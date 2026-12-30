import { HubError, requestForbidden } from "../errors.js";
import { callerIsOwner } from "../gates.js";
import { MESSAGE_TEXT_HIDDEN } from "../../services/messages/wolf-messages.js";
import { writeActor } from "../actor.js";
import { parseBody, send, checkV1Body } from "../http.js";
import { isToolAskId } from "../../services/connections/tool-asks.js";
import { packBlocks } from "./connections.js";
import { WORK_ID } from "@wolfpack/work";
import { loadWorkState } from "@wolfpack/kb-store/client";
import { CreateApprovalRequestBodySchema, DecideRequestsBodySchema, type ApprovalRequest, type ToolAsk, type ToolAskAction } from "@wolfpack/protocol";
import type { Handler } from "../router.js";

export const APPROVALS_ROUTE_NAMES = [
  "hubCreateApproval",
  "hubListApprovals",
  "hubGetApproval",
  "hubDecideApprovals",
  "hubApproveApproval",
  "hubRejectApproval",
] as const;
type Name = (typeof APPROVALS_ROUTE_NAMES)[number];

/** A device that is not the owner's sees a message or tool call listed, without its content (a worker token is checked by the route itself). */
function shownTo<T extends ApprovalRequest>(ctx: Parameters<Handler>[0], identity: Parameters<Handler>[1]["identity"], r: T): T {
  const full = !identity || identity.kind === "worker" || (!!identity.tokenId && callerIsOwner(ctx.tokens.list(), identity.tokenId));
  // The owner's name for a connection is new to anyone else, a wolf's own token included.
  if (full && !(identity?.kind === "worker" && r.kind === "tool_call")) return r;
  if (r.kind === "message") return { ...r, text: MESSAGE_TEXT_HIDDEN };
  if (r.kind !== "tool_call") return r;
  const { connection: _c, ...unnamed } = r;
  if (full) return unnamed as T;
  const { reason: _r, ...request } = unnamed;
  const { reason: _a, digest: _d, attempt: _t, action, ...ask } = r.ask as ToolAsk;
  const { argsJson: _j, summary: _s, precondition: _p, ...shown } = action as ToolAskAction;
  return { ...request, ask: { ...ask, action: { ...shown, argsHidden: true } } } as T;
}

/** Never for an approval, which must fail when the blocks are unknown. */
const knownBlocks = (ctx: Parameters<Handler>[0]) => packBlocks(ctx).catch(() => undefined);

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
  if (isToolAskId(params.rid!)) {
    const blocks = approve ? await packBlocks(ctx) : await knownBlocks(ctx);
    return send(res, 200, { request: ctx.connections.asks.decide(params.rid!, approve, by, reason, blocks) });
  }
  const staged = approve ? await ctx.approvals.stageRequest(params.rid) : undefined;
  let done: Awaited<ReturnType<typeof decideRequestOnce>>;
  try {
    done = await writeWork(actor, () => decideRequestOnce(params.rid, approve ? "approve" : "reject", by, reason, staged));
  } finally {
    staged?.discard();
  }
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
          if (item && String(item.assignee ?? "") !== actor.id) throw new HubError("forbidden", "only the assigned wolf or the owner can ask for this");
        }
        // `preview.tidy` is the hub's own (the preview job holds it): a filed request never brings one.
        const { tidy: _drop, ...previewRest } = body.preview ?? ({} as { tidy?: unknown });
        return approvals.create(params.id, body.preview ? { ...body, preview: previewRest as never } : body, {
          wolf: body.wolf ?? actor.id,
          ...(body.thread ? { thread: body.thread } : {}),
        });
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
      // A client that does not ask predates message requests (no work item): its whole list would fail to parse.
      const include = url.searchParams.get("include") ?? "";
      const withMessages = ["message", "tool_call"].includes(include);
      const workId = url.searchParams.get("workId") ?? undefined;
      const found: ApprovalRequest[] = approvals.list({ status, workId }).filter((r) => withMessages || r.kind !== "message");
      if (include === "tool_call" && workId === undefined) found.push(...ctx.connections.asks.requests(status, await knownBlocks(ctx)));
      return send(res, 200, { requests: found.map((r) => shownTo(ctx, identity, r)) });
    },
    hubGetApproval: async (ctx, { res, params, identity }) => {
      const { registry, approvals } = ctx;
      const hosted = (wolf: string) =>
        (registry.list("wolves") as { name: string; host?: string }[]).some((w) => w.name === wolf && w.host === identity!.hostId);
      const ownWolf = identity?.scope.kind === "wolf" ? identity.scope.wolf : undefined;
      const toolAsk = isToolAskId(params.rid!);
      if (toolAsk && identity?.kind === "worker" && (!ownWolf || !hosted(ownWolf) || ctx.connections.asks.wolfOf(params.rid!) !== ownWolf))
        throw requestForbidden("not your request");
      const r = toolAsk ? ctx.connections.asks.get(params.rid!, await knownBlocks(ctx)) : approvals.get(params.rid);
      // Of worker tokens, only the sender's own wolf token reads a message or a tool call: a machine or legacy host token does not.
      const sender = r.kind === "message" ? r.from : r.kind === "tool_call" ? r.requestedBy.wolf : undefined;
      const othersContent = sender !== undefined && ownWolf !== sender;
      if (identity?.kind === "worker" && (othersContent || !hosted(r.requestedBy.wolf))) throw requestForbidden("not your request");
      return send(res, 200, { request: shownTo(ctx, identity, r) });
    },
    hubDecideApprovals: async (ctx, { req, res, identity }) => {
      const { writeWork, announceRequestDecided, decideRequestOnce, readBody } = ctx;
      const { ownerCaller } = ctx.gates;
      if (identity?.kind === "worker") throw requestForbidden("only the owner can decide an approval request");
      ownerCaller(identity);
      const { decisions } = parseBody(DecideRequestsBodySchema, await readBody(req));
      const actor = writeActor(req);
      const by = { actor: actor.id, device: identity?.tokenId ?? "unknown" };
      // One writeWork per decision, in input order: an approve stages its contribution off the loop first (as decideOne does),
      // so the synchronous part of each write stays short and several graduations never run as one blocking batch.
      // Each id has its own try/catch so one failure never aborts the rest; the first occurrence of an id wins.
      const seen = new Set<string>();
      const outcomes: Array<{ id: string; ok: true; request: ApprovalRequest } | { id: string; ok: false; error: { code: string; message: string } }> = [];
      for (const d of decisions) {
        if (seen.has(d.id)) {
          outcomes.push({ id: d.id, ok: false, error: { code: "invalid_request", message: "duplicate in batch" } });
          continue;
        }
        seen.add(d.id);
        let staged: Awaited<ReturnType<typeof ctx.approvals.stageRequest>> | undefined;
        try {
          if (isToolAskId(d.id)) {
            if (d.action === "approve") throw new HubError("invalid_request", "a tool call is approved on its own, not in a batch");
            const request = ctx.connections.asks.decide(d.id, false, by, d.reason, await knownBlocks(ctx));
            outcomes.push({ id: d.id, ok: true, request });
            continue;
          }
          staged = d.action === "approve" ? await ctx.approvals.stageRequest(d.id) : undefined;
          const request = await writeWork(actor, () => decideRequestOnce(d.id, d.action, by, d.reason, staged));
          outcomes.push({ id: d.id, ok: true, request });
        } catch (e) {
          outcomes.push({
            id: d.id,
            ok: false,
            error: { code: e instanceof HubError ? e.code : "internal", message: e instanceof Error ? e.message : String(e) },
          });
        } finally {
          staged?.discard();
        }
      }
      for (const o of outcomes) {
        if (!o.ok || o.request.kind === "tool_call") continue; // the ask store announces its own changes
        try {
          await announceRequestDecided(o.request as Awaited<ReturnType<typeof decideRequestOnce>>);
        } catch (e) {
          console.warn(`[hubd] announce of decided request ${o.id} failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      return send(res, 200, { results: outcomes });
    },
    hubApproveApproval: decideOne,
    hubRejectApproval: decideOne,
  };
}

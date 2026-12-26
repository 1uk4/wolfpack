import { HubError } from "../errors.js";
import { send, checkV1Body, parseBody, sendWork } from "../http.js";
import { DOMAIN_RE, queryWorkItems, WORK_LIST_MAX_IDS, readWorkRecordFor, workEtag, ifMatchOf } from "../../services/work/work-reads.js";
import { WORK_ID } from "@wolfpack/work";
import {
  CreateWorkRequestSchema,
  ifNoneMatchHits,
  BatchPatchRequestSchema,
  RecordAppendBodySchema,
  PatchWorkBatchSchema,
  SinglePatchWorkOpSchema,
  type WorkApprovalRequest,
} from "@wolfpack/protocol";
import { writeActor } from "../actor.js";
import {
  createItem,
  deleteItem,
  applyBatch,
  normalisePatch,
  applyOps,
  applyPatchOps,
  holdItem,
  holdTarget,
  NOT_ASSIGNEE,
} from "../../services/work/work-writes.js";
import { LOOP_OWNER_ONLY_MESSAGE, ownerOnlyGate } from "../../services/work/owner-gate.js";
import { gateRole } from "../../services/work/work-write-gate.js";
import { loadWorkState, resolveWorkItem } from "@wolfpack/kb-store/client";
import { cachedWorkState } from "../../services/work/work-state.js";
import { fileStaleWrite } from "../../services/work/work-conflict.js";
import { shapeOfSync } from "../../services/workspaces/workspace-shapes.js";
import type { Handler } from "../router.js";

export const WORK_ROUTE_NAMES = [
  "hubListWork",
  "hubGetWorkRecord",
  "hubCreateWork",
  "hubGetWork",
  "hubPatchWorkBatch",
  "hubRecordWork",
  "hubPatchWork",
  "hubDeleteWork",
  "hubHoldWork",
  "hubUnholdWork",
] as const;
const WORK_LIST_PARAMS: ReadonlySet<string> = new Set([
  "domain",
  "workspace",
  "ids",
  "stage",
  "assignee",
  "partOf",
  "kind",
  "area",
  "fields",
  "archived",
  "graduated",
  "limit",
  "cursor",
]);
type Name = (typeof WORK_ROUTE_NAMES)[number];

const holdOrRelease: Handler = async (ctx, { req, res, url, params, identity, m }) => {
  const { dataDir } = ctx;
  const { roots, registry, keyedWrite, filingFor, mismatchAnswer, itemDomain, approvals, bus } = ctx;
  const { wolfActorFor, namedWolf } = ctx.gates;
  // F7-5: start / release. Assignee-only; a wolf that is not the assignee is refused and an assign request is filed for the owner.
  const release = m.name === "hubUnholdWork";
  const tokenActor = writeActor(req);
  const actor = wolfActorFor(tokenActor, await namedWolf(req, tokenActor));
  if (!WORK_ID.test(params.id)) throw new HubError("invalid_request", "malformed work item id");
  const ifMatch = ifMatchOf(req.headers["if-match"]);
  const worker = identity?.kind === "worker";
  const asWolf = worker || actor.kind === "wolf";
  let filed: WorkApprovalRequest | undefined;
  let out: { status: number; body: unknown };
  try {
    // Checked inside the queue, so it is ordered against a retire. A wolf with no registry entry is not refused (registry optional until cutover).
    out = await keyedWrite(req, url.pathname, actor, 200, null, (ctx) => {
      if (registry.isRetired(actor.id as never)) throw new HubError("forbidden", "a retired wolf cannot start or release work");
      const target = loadWorkState(roots).get(params.id as never);
      if (target && worker) gateRole(registry.rolesOf(actor.id), actor.id, target.domain, "write-items"); // the PATCH gate's code (forbidden)
      // A start the hub would refuse or that writes nothing (no target stage) files no card: it runs the hold path below and answers its real 4xx or no-op.
      const to = release ? undefined : holdTarget(roots, params.id, shapeOfSync(dataDir, String(target?.domain ?? "")));
      if (release || to !== undefined) {
        const queued = {
          method: release ? ("DELETE" as const) : ("PUT" as const),
          path: url.pathname,
          body: (release ? {} : { stage: to }) as Record<string, unknown>,
          outboxType: "work" as const,
        };
        if (fileStaleWrite(filingFor(req, actor, worker), ctx, params.id, queued, mismatchAnswer, ifMatch)) return null;
      }
      try {
        const item = holdItem(roots, params.id, actor.id, shapeOfSync(dataDir, String(target?.domain ?? "")), release);
        return { item, etag: workEtag(roots, params.id) };
      } catch (e) {
        if (!(e instanceof HubError) || e.details?.code !== NOT_ASSIGNEE || release || !asWolf) throw e;
        // Not the assignee: ask the owner to assign it to this wolf. One pending request per item: a repeat names the same one.
        let requestId: string | undefined;
        try {
          filed = approvals.create(params.id, { kind: "reassign", target: actor.id, wolf: actor.id }, { wolf: actor.id });
          requestId = filed.id;
        } catch (f) {
          if (!(f instanceof HubError)) throw f;
          if (f.details?.reason === "request_pending") requestId = f.details?.requestId === undefined ? undefined : String(f.details.requestId);
        }
        throw new HubError("forbidden", e.message, { code: NOT_ASSIGNEE, ...(requestId ? { requestId } : {}) });
      }
    });
  } finally {
    if (filed) {
      bus.emit({ type: "work-request-changed", requestId: filed.id, itemId: filed.workId, kind: filed.kind, status: "pending" });
      bus.requestFiled(filed, itemDomain(filed.workId));
    }
  }
  return sendWork(res, out.status, out.body);
};

export function createHubWorkRoutes(): Record<Name, Handler> {
  return {
    hubListWork: async (ctx, { res, url, identity }) => {
      const { roots, requireKbDomain, readableKbDomains } = ctx;
      const q = url.searchParams;
      for (const k of q.keys())
        if (!WORK_LIST_PARAMS.has(k))
          throw new HubError("invalid_request", `unknown filter ${JSON.stringify(k.slice(0, 40))}; GET /v1/work takes ${[...WORK_LIST_PARAMS].join(", ")}`);
      if (q.has("domain") && q.has("workspace") && q.get("domain") !== q.get("workspace"))
        throw new HubError("invalid_request", "domain and workspace name the same filter and differ; send one");
      const domain = q.get("domain") ?? q.get("workspace"); // v1 names it `workspace`
      const wanted = (q.get("ids") ?? "")
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
      if (wanted.length > WORK_LIST_MAX_IDS) throw new HubError("invalid_request", `ids: at most ${WORK_LIST_MAX_IDS} ids per request`);
      const partOf = q.get("partOf") ?? undefined;
      if (!domain && wanted.length === 0 && !partOf) throw new HubError("invalid_request", "domain is required");
      if (domain && !DOMAIN_RE.test(domain)) throw new HubError("invalid_request", "domain must be lower-case letters, digits and hyphens");
      const flag = q.get("graduated");
      if (flag !== null && flag !== "true" && flag !== "false") throw new HubError("invalid_request", "graduated must be true or false");
      const archived = q.get("archived");
      if (archived !== null && archived !== "0" && archived !== "1") throw new HubError("invalid_request", "archived must be 0 or 1");
      if (q.get("fields") !== null && q.get("fields") !== "summary") throw new HubError("invalid_request", "fields must be summary");
      if (domain) requireKbDomain(identity, domain);
      // Without a domain (ids or partOf only) the answer spans the domains this caller may read.
      const domains = domain ? [domain] : readableKbDomains(identity);
      const limitRaw = q.get("limit");
      if (limitRaw !== null && (!/^\d+$/.test(limitRaw) || Number(limitRaw) < 1 || Number(limitRaw) > 500))
        throw new HubError("invalid_request", "limit must be 1 to 500");
      const cursor = q.get("cursor");
      const answer = queryWorkItems(roots, domains, {
        ...(wanted.length ? { ids: wanted } : {}),
        ...(q.get("stage") ? { stage: q.get("stage")! } : {}),
        ...(q.get("assignee") ? { assignee: q.get("assignee")! } : {}),
        ...(partOf ? { partOf } : {}),
        ...(q.get("kind") ? { kind: q.get("kind")! } : {}),
        ...(q.get("area") ? { area: q.get("area")! } : {}),
        includeArchived: flag === "true" || archived === "1",
      });
      if (limitRaw === null && cursor === null) return send(res, 200, { ...answer, next: null });
      // Paging: items in id order, the cursor is the last id of the previous page; `next` is null on the last page.
      const sorted = [...answer.items].sort((a, b) => ((a.id as string) < (b.id as string) ? -1 : 1));
      const rest = cursor === null ? sorted : sorted.filter((i) => (i.id as string) > cursor);
      const size = limitRaw === null ? 100 : Number(limitRaw);
      const page = rest.slice(0, size);
      return send(res, 200, { items: page, next: rest.length > size ? (page[page.length - 1]!.id as string) : null });
    },
    hubGetWorkRecord: async (ctx, { res, params }) => {
      const { roots } = ctx;
      if (!WORK_ID.test(params.id)) throw new HubError("invalid_request", "malformed work item id");
      const rec = readWorkRecordFor(roots, params.id);
      if (!rec) throw new HubError("not_found", `work item ${params.id}`);
      return send(res, 200, rec);
    },
    hubCreateWork: async (ctx, { req, res, url, identity, m }) => {
      const { roots, registry, keyedWrite, readBody } = ctx;
      const { wolfActorFor } = ctx.gates;
      const actor = writeActor(req);
      const rawBody = await readBody(req);
      // An array creates several items in one request (1 to 50, all or nothing at the gate; the answer is `{items: [{id, item}]}`).
      if (Array.isArray(rawBody) && rawBody.length > 50) throw new HubError("invalid_request", "at most 50 items per request");
      const bodies = Array.isArray(rawBody)
        ? (checkV1Body("POST", "/v1/work", rawBody), rawBody.map((b) => parseBody(CreateWorkRequestSchema, b)))
        : [parseBody(CreateWorkRequestSchema, rawBody)];
      const gateCreate = (body: (typeof bodies)[number]) => {
        if (body.loop !== undefined && actor.kind !== "operator") throw new HubError("forbidden", LOOP_OWNER_ONLY_MESSAGE);
        if (identity?.kind === "worker") {
          // Same as the proxy: the write-items role on the workspace; the new item is the wolf's own (or under a feature, that feature's wolf).
          const named = req.headers["x-wolf"];
          const wolf = wolfActorFor(actor, typeof named === "string" ? named : undefined).id;
          gateRole(registry.rolesOf(wolf), wolf, body.domain, "write-items");
          if (body.assignee !== wolf) {
            const parent = body.partOf ? loadWorkState(roots).get(body.partOf as never) : undefined;
            if (!parent || String(parent.assignee ?? "") !== body.assignee)
              throw new HubError("forbidden", "a wolf can only create a loose item for itself; only the owner can assign one to another wolf");
          }
        }
      };
      const out = await keyedWrite(req, url.pathname, actor, 201, rawBody, () => {
        for (const b of bodies) gateCreate(b);
        // All or nothing: when a later item fails to create, the ones already made are deleted again and the failure answers the request.
        const made: ReturnType<typeof createItem>[] = [];
        try {
          for (const b of bodies) made.push(createItem(roots, b));
        } catch (e) {
          for (const m of made.reverse()) {
            try {
              deleteItem(roots, m.id);
            } catch {
              /* best effort: the original failure is the answer */
            }
          }
          throw e;
        }
        return Array.isArray(rawBody) ? { items: made } : made[0]!;
      });
      return sendWork(res, out.status, out.body);
    },
    hubGetWork: async (ctx, { req, res, params, identity }) => {
      const { roots, readableDomains } = ctx;
      if (!WORK_ID.test(params.id)) throw new HubError("invalid_request", "malformed work item id");
      const item = cachedWorkState(roots).get(params.id as never);
      const etag = item ? workEtag(roots, params.id) : undefined;
      if (!item || !etag) throw new HubError("not_found", `work item ${params.id}`);
      const readable = readableDomains(identity!);
      if (readable && !readable.has(String(item.domain))) throw new HubError("not_found", `work item ${params.id}`); // a worker host's foreign domain looks absent
      const inm = req.headers["if-none-match"];
      if (ifNoneMatchHits(typeof inm === "string" ? inm : undefined, `"${etag}"`)) {
        res.writeHead(304, { ETag: `"${etag}"` });
        return void res.end();
      }
      return sendWork(res, 200, { item, etag, body: resolveWorkItem(roots, String(item.domain), String(item.id))?.body ?? null });
    },
    hubPatchWorkBatch: async (ctx, { req, res, url, identity }) => {
      const { roots, keyedWrite, filingFor, mismatchAnswer, readBody } = ctx;
      const { gateWorkerWrites, gateWorkerArchive } = ctx.gates;
      let actor = writeActor(req);
      const raw = await readBody(req);
      const body = parseBody(BatchPatchRequestSchema, raw);
      const entries = body.ops.map(({ id, if_match, ...fields }) => {
        if (!WORK_ID.test(id)) throw new HubError("invalid_request", "malformed work item id");
        return { id, ifMatch: if_match, ops: normalisePatch(fields as never) };
      });
      const gateState = loadWorkState(roots);
      const gates = entries.map((e) => ownerOnlyGate(e.ops, !!gateState.get(e.id as never)?.loop)).filter((g) => g !== null);
      if (gates.length > 0) actor = writeActor(req, { ownerOnly: true, ...(gates.find((g) => g.message) ?? {}) });
      const out = await keyedWrite(
        req,
        url.pathname,
        actor,
        200,
        raw,
        (ctx) => {
          gateWorkerWrites(req, actor, entries); // every item first: one forbidden item refuses the whole batch
          // Validate every op's target and If-Match first (nothing is applied until all hold). On a replay the first stale op files ONE conflict card
          // (that op alone as a single PATCH of its item) and the whole batch applies nothing; live, it is a plain 409 naming the op (F18: 412).
          const filing = filingFor(req, actor, identity?.kind === "worker");
          for (const [index, e] of entries.entries()) {
            if (!loadWorkState(roots).get(e.id as never))
              throw new HubError("not_found", `work item ${e.id} not found (op ${index})`, { index: String(index), id: e.id });
            const { id: _id, if_match: _im, ...fields } = body.ops[index]!;
            if (
              fileStaleWrite(
                filing,
                ctx,
                e.id,
                { method: "PATCH", path: `/v1/work/${e.id}`, body: fields, outboxType: "work" },
                mismatchAnswer,
                e.ifMatch,
                index,
              )
            )
              return null;
          }
          applyBatch(
            roots,
            entries.map((e) => ({ id: e.id, ops: e.ops })),
          );
          return { results: entries.map((e) => ({ id: e.id, etag: workEtag(roots, e.id)! })) };
        },
        () => gateWorkerArchive(actor, entries),
      );
      return sendWork(res, out.status, out.body);
    },
    hubRecordWork: async (ctx, { req, res, url, params, identity }) => {
      const { roots, keyedWrite, filingFor, mismatchAnswer, readBody } = ctx;
      const { gateWorkerWrites } = ctx.gates;
      const actor = writeActor(req);
      if (!WORK_ID.test(params.id)) throw new HubError("invalid_request", "malformed work item id");
      const raw = await readBody(req);
      const body = parseBody(RecordAppendBodySchema, raw);
      const ops = normalisePatch({ op: "recordAppend", lines: body.lines, group: body.group } as never);
      const ifMatchRaw = ifMatchOf(req.headers["if-match"]);
      const out = await keyedWrite(req, url.pathname, actor, 200, raw, (ctx) => {
        gateWorkerWrites(req, actor, [{ id: params.id, ops }]);
        if (
          fileStaleWrite(
            filingFor(req, actor, identity?.kind === "worker"),
            ctx,
            params.id,
            { method: "POST", path: url.pathname, body, outboxType: "record" },
            mismatchAnswer,
            ifMatchRaw,
          )
        )
          return null;
        const recordAdded = { count: 0 };
        applyOps(roots, params.id, ops, {}, { recordAdded });
        return { ok: true as const, etag: workEtag(roots, params.id)!, added: recordAdded.count };
      });
      return sendWork(res, out.status, out.body);
    },
    hubPatchWork: async (ctx, { req, res, url, params, identity }) => {
      const { roots, keyedWrite, filingFor, mismatchAnswer, knownWolfOrThrow, readBody } = ctx;
      const { gateWorkerWrites, gateWorkerArchive } = ctx.gates;
      let actor = writeActor(req);
      if (!WORK_ID.test(params.id)) throw new HubError("invalid_request", "malformed work item id");
      // Pick the arm by shape so a malformed body reports the real issue, not a bare "invalid_union".
      const raw = await readBody(req);
      const isBatch = typeof raw === "object" && raw !== null && "ops" in raw;
      const ops = normalisePatch(isBatch ? parseBody(PatchWorkBatchSchema, raw) : parseBody(SinglePatchWorkOpSchema, raw));
      const gate = ownerOnlyGate(ops, !!loadWorkState(roots).get(params.id as never)?.loop);
      if (gate) actor = writeActor(req, { ownerOnly: true, ...gate });
      const ifMatch = ifMatchOf(req.headers["if-match"]);
      const out = await keyedWrite(
        req,
        url.pathname,
        actor,
        200,
        raw,
        (ctx) => {
          gateWorkerWrites(req, actor, [{ id: params.id, ops }]);
          if (
            fileStaleWrite(
              filingFor(req, actor, identity?.kind === "worker"),
              ctx,
              params.id,
              { method: "PATCH", path: url.pathname, body: raw, outboxType: "work" },
              mismatchAnswer,
              ifMatch,
            )
          )
            return null;
          // The old proxy's write half: a move under another wolf's feature is a handoff (the task takes that feature's assignee); an unknown assignee is a 400.
          const { item, reassigned } = applyPatchOps(roots, params.id, ops, { knownWolf: knownWolfOrThrow });
          return { item, etag: workEtag(roots, params.id), ...(reassigned ? { reassigned } : {}) };
        },
        () => gateWorkerArchive(actor, [{ id: params.id, ops }]),
      );
      return sendWork(res, out.status, out.body);
    },
    hubDeleteWork: async (ctx, { req, res, params, identity }) => {
      const { roots, writeWork, sweepOrphanRequests } = ctx;
      const actor = writeActor(req);
      if (!WORK_ID.test(params.id)) throw new HubError("invalid_request", "malformed work item id");
      if (identity?.kind === "worker") throw new HubError("forbidden", "a worker token cannot delete work items; only the owner can"); // the proxy has no DELETE either
      const deleted = await writeWork(actor, () => {
        const ids = deleteItem(roots, params.id);
        sweepOrphanRequests();
        return ids;
      });
      return send(res, 200, { deleted });
    },
    hubHoldWork: holdOrRelease,
    hubUnholdWork: holdOrRelease,
  };
}

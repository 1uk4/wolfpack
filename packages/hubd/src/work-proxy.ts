/**
 * The hub-proxied Work API for VPS wolves: `<hub>/v1/workapi/work[...]`, the SAME request/response shapes as the agent's `/work` routes
 * (packages/agent routes/work.ts), so a wolf points WORK_ENDPOINT at `<hub>/v1/workapi` and its WorkClient / memory readers work unchanged.
 * Auth: the wolf's own hub token, sent as `X-API-Key` (what those clients send); dispatch maps it to a bearer for THIS prefix only.
 * hubd stays the single ledger writer: every write goes through the same write queue and kb work-ops as `/v1/work`.
 *
 * WHITELIST (everything else is 404/405): GET /work, GET /work/:id, POST /work, PATCH /work/:id, POST /work/:id/graduate.
 * No DELETE.
 *
 * GATE for a WORKER token acting as wolf W (X-Wolf, else the host's only active wolf; its host's wolves = the ACTIVE wolves the registry places on it):
 *   reads   only items whose domain is subscribed by one of those wolves (list is filtered, a foreign item is 404 as if absent);
 *   notes   a request made only of `note` ops and/or `section` ops named exactly "Record" (the `## Record` heading) is open to any item;
 *           a batch mixing in other ops goes through the full gate (the Record is memory's fold, written by whichever wolf holds the work);
 *   write / move / assign / graduate  only items assigned to W (no domain check on writes: the gate checks only the assignee;
 *           an unassigned item can only be changed by the owner);
 *   move    under a feature held by another wolf X is a handoff: the task is also assigned to X in the same write (`reassigned` in the answer);
 *   create  assigned to W (no parent, or the Inbox), or under any feature (the item takes that feature's assignee); in a subscribed domain.
 * Decisions: write checks use the assignee only, so a worker can get 403 (or note) on items in domains it cannot read; this is accepted.
 * Create keeps the domain check on purpose, so a worker cannot create into a domain its host does not subscribe to.
 * Only TASKS hand off on a move; a feature moved under another feature keeps its assignee.
 * The item read, the gate and the handoff lookup of PATCH/graduate run inside the write queue, so they cannot race another write.
 * `assign` (any caller) must name an active wolf of the registry. Assigning a feature also reassigns its open child tasks (not shipped,
 * live or archived): all for the owner, only those held by W for a worker; the others are left alone.
 * A worker cannot write the Record of an ARCHIVED item, held or not: 409 `item is archived; its Record is closed` (code record_closed).
 * Notes on an archived item are not refused (unchanged).
 * The create path reads the parent feature OUTSIDE the write queue, so a feature reassigned mid-request is not seen (low risk).
 * Console/operator tokens can do anything (same whitelist). Errors are `{error: string}` like the agent's.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { filterWork, loadWorkState, resolveWorkItem, type CreateWorkInput, type WorkId, type WorkQuery, roleOfWorkKind } from "@wolfpack/kb/client";
import type { KbRoots } from "@wolfpack/kb/shared";
import { OWNER_ASSIGNEE, roleCan, type WolfRole, type WorkspacePermission } from "@wolfpack/protocol";
import { REPLAY_HEADER, type ConflictPayload, CreateWorkRequestSchema, ifNoneMatchHits, PatchWorkBatchSchema, PatchWorkOpSchema, type Actor } from "@wolfpack/protocol";
import type { AuthIdentity } from "./auth.js";
import { HubError } from "./errors.js";
import { cachedWorkState } from "./work-state.js";
import { assertIfMatch, etagOfItem, ifMatchOf } from "./work-reads.js";
import { IDEMPOTENCY_MISMATCH_MESSAGE, idempotencyKeyOf, legacyScopeOf, requestHash, type WorkIdempotency } from "./work-idempotency.js";
import { createItem, graduateItem, mapWorkError, applyPatchOps, normalisePatch, applyOps, type WorkOp, WORK_STORE_PERMISSION_DENIED, PARENT_CLOSED, WORK_STORE_READ_ONLY, RECORD_CLOSED, LOG_FULL } from "./work-writes.js";

export const WORK_PROXY_PREFIX = "/v1/workapi";
/** The refusal for a worker's loose create for another wolf: names who can do it. */
export const LOOSE_CREATE_FOREIGN_WOLF = "a wolf can only create a loose item for itself; only the owner can assign one to another wolf";
/** Most ids one `GET /work?ids=` may name. */
const MAX_IDS = 200;
const WORK_ID = /^work-[a-z0-9-]+-[a-z0-9]{4,}$/i;

interface WolfRow {
  name: string;
  host?: string;
  status?: string;
  domains?: string[];
}
export interface WorkProxyDeps {
  roots: KbRoots;
  wolves: () => WolfRow[];
  /** A wolf's role map from pack.yaml (workspace -> role): what decides its item writes (decision 0027). */
  rolesOf: (wolf: string) => Readonly<Record<string, WolfRole>> | undefined;
  readBody: (req: IncomingMessage) => Promise<unknown>;
  /** A workspace's gates from its stored shape (the default shape's gates when it has none). */
  gatesOf: (workspace: string) => Promise<Readonly<Record<"graduate" | "archive" | "reassign", "owner" | "none">>>;
  /** The write queue of /v1/work. */
  writeWork: <T>(actor: Actor, fn: () => T) => Promise<T>;
  /** The actor a worker token acts as for the named wolf (403 for a wolf of another host). Non-worker tokens: unchanged. */
  wolfActor: (tokenActor: Actor, named?: string) => Actor;
  /** First answers by `Idempotency-Key`: a resent write (a wolf's outbox replay) gets that answer and is not applied again. */
  idempotency?: WorkIdempotency;
  /** A recordAppend was applied to this item (it appends no ledger event, so the console is told here: work.changed). */
  recordAppended?: (id: string) => void;
  /** Files (or finds) the needs-you card for a replayed write with a stale If-Match (work-wolfpack-QH2OaKS). Absent: a stale replay is a plain 409. */
  fileConflict?: (workId: string, conflict: ConflictPayload, wolf: string) => { id: string; conflict?: { hash?: string } };
}


const respond = (res: ServerResponse, status: number, body: unknown): void => {
  const text = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text) });
  res.end(text);
};
const STATUS: Record<string, number> = { request_forbidden: 403, invalid_request: 400, forbidden: 403, not_found: 404, unauthorized: 401, busy: 503, conflict: 409 };
/** Typed write failures (HubError details.code, see ERRNO_TABLE in work-writes.ts): the status is decided by the typed code, not the protocol code. */
const TYPED_STATUS: Record<string, number> = { [WORK_STORE_READ_ONLY]: 503, [WORK_STORE_PERMISSION_DENIED]: 500, [PARENT_CLOSED]: 409, [RECORD_CLOSED]: 409, [LOG_FULL]: 409 };

/** Is this request under the proxy prefix? */
export const isWorkProxyPath = (pathname: string): boolean => pathname === `${WORK_PROXY_PREFIX}/work` || pathname.startsWith(`${WORK_PROXY_PREFIX}/work/`);

export async function handleWorkProxy(d: WorkProxyDeps, req: IncomingMessage, res: ServerResponse, url: URL, identity: AuthIdentity, tokenActor: Actor): Promise<void> {
  try {
    const rest = url.pathname.slice(`${WORK_PROXY_PREFIX}/work`.length).split("/").filter(Boolean); // [] | [id] | [id, "graduate"]
    const method = req.method ?? "GET";
    const worker = identity.kind === "worker";
    const named = typeof req.headers["x-wolf"] === "string" ? (req.headers["x-wolf"] as string) : undefined;
    const mine = worker ? d.wolves().filter((w) => w.host === identity.hostId && w.status === "active") : [];
    const myNames = new Set(mine.map((w) => w.name));
    const myDomains = new Set(mine.flatMap((w) => w.domains ?? []));
    const domainOk = (domain: unknown): boolean => !worker || myDomains.has(String(domain));
    // The acting actor, resolved once per request: wolfActor names the wolf (X-Wolf, or the host's only active wolf) or refuses.
    let actorMemo: Actor | undefined;
    const actorOf = (): Actor => (actorMemo ??= d.wolfActor(tokenActor, named));
    const forbid = (m: string): never => {
      throw new HubError("forbidden", m);
    };
    /** Owner rule (work-wolfpack-OEPh0RF): a wolf never graduates, archives or reassigns on its own; it files a request. */
    const needsApproval = (): never => {
      throw new HubError("request_forbidden", "file an approval request (POST /work/:id/requests)");
    };
    /** The role table decides a wolf's write on a workspace; an owner or console token is never asked. */
    const needPermission = (domain: unknown, permission: WorkspacePermission): void => {
      if (!worker) return;
      const wolf = actorOf().id;
      const roles = d.rolesOf(wolf);
      const ws = String(domain);
      const role = roles && Object.hasOwn(roles, ws) ? roles[ws] : undefined;
      if (role === undefined || !roleCan(role, permission)) forbid(`wolf ${JSON.stringify(wolf.slice(0, 40))} has ${role ? `the ${role} role` : "no role"} on workspace ${JSON.stringify(ws.slice(0, 60))}, which does not allow ${permission}`);
    };
    /** A worker's graduate, archive or reassign: gate `owner` means file a request; gate `none` means the role acts directly (write-items; assign for a reassign). */
    const gatedAction = async (domain: unknown, name: "graduate" | "archive" | "reassign"): Promise<void> => {
      const gates = await d.gatesOf(String(domain));
      if (gates[name] === "owner") needsApproval();
      needPermission(domain, name === "reassign" ? "assign" : "write-items");
    };
    const NO_ASSIGNEE = "this item has no assignee; only the owner can change it";
    const gate = (item: { assignee?: unknown }, w: string): void => {
      if (!item.assignee) forbid(NO_ASSIGNEE);
      if (String(item.assignee) !== w) forbid(`assigned to ${String(item.assignee)}; only ${String(item.assignee)} or the owner can change it`);
    };
    // An assign target (and a handoff target) must be an active wolf the hub knows; applies to the owner too.
    const knownWolf = (name: string): void => {
      if (name !== OWNER_ASSIGNEE && !d.wolves().some((w) => w.name === name && w.status === "active")) throw new HubError("invalid_request", `unknown assignee ${JSON.stringify(name).slice(0, 80)}: not an active wolf known to this hub`);
    };
    /** Write lookups: the gate checks only the assignee (the domain check of round 1 is dropped on purpose), so no domain filter. */
    const writeItemOf = (id: string) => {
      if (!WORK_ID.test(id)) throw new HubError("invalid_request", "malformed work item id");
      const item = loadWorkState(d.roots).get(id as never);
      if (!item) throw new HubError("not_found", `Work item not found: ${id}`);
      return item;
    };
    // A write with a key runs at most once: checked and recorded inside the write queue, so two resends cannot both apply.
    // Only writes use a key: a read with a malformed one is answered, not refused.
    const rawKey = ["POST", "PATCH", "PUT", "DELETE"].includes(method) ? idempotencyKeyOf(req.headers["idempotency-key"]) : undefined;
    // NOTE: the gate checks that run before `once` (needsApproval, forbid, knownWolf, the fast 400/404 lookups) run BEFORE the replay
    // lookup, so a replay can be refused (403/404) after state changed since the first answer; only a request that passes them replays.
    const once = async (actor: Actor, status: number, rawBody: unknown, fn: (ctx: { scope?: string; hash?: string; unstored?: { status: number; body: unknown } }) => unknown): Promise<void> => {
      // Scoped by the ACTING identity (actor kind + wolf name for a worker token, the owner id for owner/console), not the token: tokens are not
      // exported, so a token-scoped key could never match after a hub move or a re-pair and the replay would apply twice.
      const key = rawKey && d.idempotency ? JSON.stringify([actor.kind, actor.id, rawKey]) : undefined;
      const hash = key ? requestHash(method, url.pathname, rawBody) : undefined;
      const out = await d.writeWork(actor, () => {
        // A key stored before the scope became [kind, id, key] sits under the legacy [id, key] scope: a miss falls back to it (same rules).
        const legacy = key ? legacyScopeOf(key) : undefined;
        const seen = key ? d.idempotency!.get(key) ?? (legacy ? d.idempotency!.get(legacy) : undefined) : undefined;
        // A legacy record has no hash: replay only. Otherwise the same key must come with the same request.
        // `idempotency_mismatch` is a v1 protocol code (422) outside the HubError enum, so it is returned as an answer, not thrown.
        if (seen && seen.hash && seen.hash !== hash) return { status: 422, body: { error: IDEMPOTENCY_MISMATCH_MESSAGE, code: "idempotency_mismatch" } }; // answered, never stored
        if (seen) return { status: seen.status, body: seen.body };
        // `ctx.unstored`: an answer that is not final (a pending conflict card) is returned but not stored, so the same key can get its later final answer.
        const ctx: { scope?: string; hash?: string; unstored?: { status: number; body: unknown } } = { scope: key, hash };
        const result = fn(ctx);
        if (ctx.unstored) return ctx.unstored;
        const answer = { status, body: result, hash };
        if (key) d.idempotency!.add(key, answer);
        return answer;
      });
      respond(res, out.status, out.body);
    };
    const itemOf = (id: string) => {
      if (!WORK_ID.test(id)) throw new HubError("invalid_request", "malformed work item id");
      const item = cachedWorkState(d.roots).get(id as never);
      if (!item || !domainOk(item.domain)) throw new HubError("not_found", `Work item not found: ${id}`); // a foreign domain looks absent
      return item;
    };

    // A reader that already hung up gets nothing: skip the state load and the serialization (a retry storm must not queue work nobody reads).
    const gone = (): boolean => req.socket?.destroyed === true || res.destroyed || res.writableEnded;
    if (method === "GET" && gone()) return;
    if (rest.length === 0 && method === "GET") {
      const q: WorkQuery = {};
      for (const k of ["domain", "kind", "stage", "assignee", "area", "partOf"] as const) {
        const v = url.searchParams.get(k);
        if (v) (q as Record<string, string>)[k] = v;
      }
      // `ids`: comma-separated full work ids; only those items, IN REQUEST ORDER (deduped, unknown skipped), other filters still apply (filterWork keeps input order). Empty `ids=` = absent; over MAX_IDS = 400.
      const wanted = [...new Set((url.searchParams.get("ids") ?? "").split(",").map((s) => s.trim()).filter(Boolean))];
      if (wanted.length > MAX_IDS) throw new HubError("invalid_request", `ids: at most ${MAX_IDS} ids per request`);
      const state = cachedWorkState(d.roots);
      const pool = wanted.length ? wanted.flatMap((id) => { const it = state.get(id as WorkId); return it ? [it] : []; }) : [...state.values()];
      let items: readonly Record<string, unknown>[] = filterWork(pool, q).filter((i) => domainOk(i.domain));
      // `archived=0` drops archived items; `fields=summary` drops the heavy `log` and `successCriteria`. Without them the list is unchanged.
      if (url.searchParams.get("archived") === "0") items = items.filter((i) => !i.archived);
      if (url.searchParams.get("fields") === "summary") items = items.map(({ log: _log, successCriteria: _sc, ...slim }) => slim);
      return respond(res, 200, { items });
    }
    if (rest.length === 0 && method === "POST") {
      const rawCreate = await d.readBody(req);
      const body = CreateWorkRequestSchema.safeParse(rawCreate);
      if (!body.success) throw new HubError("invalid_request", "kind, domain, title, and assignee are required");
      if (worker) {
        needPermission(body.data.domain, "write-items");
        if (!domainOk(body.data.domain)) forbid(`this worker host has no wolf subscribed to domain ${JSON.stringify(body.data.domain).slice(0, 60)}`);
        const parent = body.data.partOf ? loadWorkState(d.roots).get(body.data.partOf as never) : undefined;
        const w = actorOf().id;
        if (parent && roleOfWorkKind(String(parent.kind)) === "deliverable" && !parent.container) {
          // Under any feature the new item takes that feature's assignee (the same rule as a move-handoff).
          if (!parent.assignee) forbid(NO_ASSIGNEE);
          knownWolf(String(parent.assignee)); // a retired or unknown wolf cannot be given new work
          body.data.assignee = String(parent.assignee);
        } else if (body.data.assignee !== w) forbid(LOOSE_CREATE_FOREIGN_WOLF);
      }
      const actor = actorOf();
      const inherited = worker && body.data.assignee !== actor.id ? { assignedTo: body.data.assignee } : {}; // says who got it when that is not the acting wolf
      return await once(actor, 201, rawCreate, () => ({ ...createItem(d.roots, body.data as CreateWorkInput), ...inherited }));
    }
    if (rest.length === 1 && method === "GET") {
      const item = itemOf(rest[0]!);
      const resolved = resolveWorkItem(d.roots, item.domain as string, item.id as string);
      const tag = etagOfItem(d.roots, item as never);
      const quoted = `"${tag.etag}"`;
      const inm = req.headers["if-none-match"];
      if (ifNoneMatchHits(typeof inm === "string" ? inm : undefined, quoted) || ifNoneMatchHits(typeof inm === "string" ? inm.replace(/"/g, "") : undefined, tag.etag)) {
        res.writeHead(304, { ETag: quoted });
        res.end();
        return;
      }
      const text = JSON.stringify({ item, body: resolved?.body ?? null, ...tag });
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text), ETag: quoted });
      res.end(text);
      return;
    }
    if (rest.length === 1 && method === "PATCH") {
      const id = rest[0]!;
      needPermission(writeItemOf(id).domain, "write-items"); // fast 400/404 before the body is read; the authoritative read happens in the queue below
      const raw = await d.readBody(req);
      const isBatch = typeof raw === "object" && raw !== null && "ops" in raw;
      const parsed = (isBatch ? PatchWorkBatchSchema : PatchWorkOpSchema).safeParse(raw);
      if (!parsed.success) throw new HubError("invalid_request", parsed.error.issues.map((i) => `${i.path.map(String).join(".") || "body"}: ${i.message}`).join("; "));
      const ifMatch = ifMatchOf(req.headers["if-match"]);
      const ops = normalisePatch(parsed.data as never);
      if (worker) {
        const dom = writeItemOf(id).domain;
        if (ops.some((o) => o.op === "archive")) await gatedAction(dom, "archive");
        if (ops.some((o) => o.op === "assign")) await gatedAction(dom, "reassign");
      }
      const actor = actorOf();
      // The item, the gate and the handoff lookup run INSIDE the write queue: a reassignment that lands between check and write is seen.
      return await once(actor, 200, raw, (ctx) => {
        const { scope, hash } = ctx;
        try {
          assertIfMatch(d.roots, id, ifMatch);
        } catch (e) {
          // A REPLAYED write (an outbox resend: key + Wolfpack-Replay) with a stale If-Match never overwrites and is not dropped: the owner decides.
          // A live write keeps the plain 409. TODO(F18): the stale If-Match becomes 412 then; the card flow is unchanged.
          // Only a worker token's outbox replays: a console/owner live write that sets the header gets the plain 409.
          const replay = worker && req.headers[REPLAY_HEADER.toLowerCase()] === "1";
          if (!(e instanceof HubError) || e.code !== "conflict" || !replay || !scope || !hash || !ifMatch || !d.fileConflict) throw e;
          const cur = loadWorkState(d.roots).get(id as never);
          if (!cur) throw e;
          const { etag, revision } = etagOfItem(d.roots, cur as never);
          const { log: _log, ...slim } = cur as unknown as Record<string, unknown>;
          const card = d.fileConflict(id, { theirs: { etag, revision, item: slim, body: resolveWorkItem(d.roots, String(cur.domain), id)?.body ?? null }, mine: { method, path: url.pathname, body: raw, ifMatch }, idempotencyKey: rawKey!, scope, hash }, actor.id);
          // A pending card found by scope belongs to the FIRST body: the same key with another body is the same 422 as the stored path.
          if (card.conflict?.hash && card.conflict.hash !== hash) {
            ctx.unstored = { status: 422, body: { error: IDEMPOTENCY_MISMATCH_MESSAGE, code: "idempotency_mismatch" } };
            return null;
          }
          // The key's answer is the owner's decision. NOTE: keys expire after 7 days (KEEP_MS); a replay after that is a fresh request and files a fresh card.
          ctx.unstored = { status: 409, body: { error: `work item ${id} changed since this write was queued; the owner has been asked which version to keep`, code: "conflict", details: { etag, requestId: card.id, status: "pending" } } };
          return null;
        }
        const state = loadWorkState(d.roots);
        const item = state.get(id as never);
        if (!item) throw new HubError("not_found", `Work item not found: ${id}`);
        // normaliseOne maps ONLY the literal "Record" to the internal name "record", so this exemption cannot be reached with another spelling.
        const isRecordWrite = (o: WorkOp): boolean => (o.op === "section" && o.name === "record") || o.op === "recordAppend";
        // A request of only notes and Record-section writes is open to any item; anything else (plan, other sections, body, a mix) goes through the full gate.
        if (worker && !ops.every((o) => o.op === "note" || isRecordWrite(o))) gate(item, actor.id);
        // The Record of an archived item is closed to workers, held or not (the owner is unaffected).
        if (worker && item.archived && ops.some(isRecordWrite)) throw new HubError("invalid_request", "item is archived; its Record is closed", { code: RECORD_CLOSED });
        // A worker's feature cascade is limited to the children it holds; the owner's reaches every open child.
        return applyPatchOps(d.roots, id, ops, { holder: worker ? actor.id : undefined, knownWolf, onRecordAppended: d.recordAppended });
      });
    }
    if (rest.length === 2 && rest[1] === "graduate" && method === "POST") {
      const id = rest[0]!;
      const gItem = writeItemOf(id);
      if (worker) await gatedAction(gItem.domain, "graduate");
      const actor = actorOf();
      return await once(actor, 200, undefined, () => {
        if (worker) gate(writeItemOf(id), actor.id); // re-read inside the queue
        return { item: graduateItem(d.roots, id) };
      });
    }
    // Known path shape with a method outside the whitelist (DELETE, ...) or an unknown path.
    throw new HubError(rest.length <= 2 ? "invalid_request" : "not_found", rest.length <= 2 ? `method ${method} is not available through the work proxy` : `no route ${url.pathname}`);
  } catch (e) {
    const err = e instanceof HubError ? e : mapWorkError(e, { write: req.method !== "GET" });
    const typed = err.details?.code;
    if (!res.headersSent) respond(res, (typed ? TYPED_STATUS[typed] : undefined) ?? STATUS[err.code] ?? 500, { error: err.message, ...(err.code === "conflict" ? { code: "conflict", details: err.details } : {}), ...(typed && TYPED_STATUS[typed] ? { code: typed } : {}), ...(err.code === "request_forbidden" ? { code: err.code } : {}) });
    else res.end();
  }
}

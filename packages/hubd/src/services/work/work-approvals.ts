/**
 * Owner-approval requests (work-wolfpack-j3QOIOu). An agent can never graduate, archive or reassign a work item on its own:
 * a worker token files a request here, and only a non-worker (owner/operator device) token approves or rejects it.
 *
 * PERSISTENCE: one JSON file, `<dataDir>/link/work-approvals.json`, rewritten atomically (temp + rename) on every change. All
 * mutations run inside the work write queue (`writeWork`), so they are ordered against every other work write and survive a restart.
 * A store whose work dir is not writable refuses the change first (the same probe every work write uses: 503 work store read-only).
 *
 * APPROVE (inside the queue): (a) the audit line is appended to the item's Record (before any stage change: an archived item closes
 * its Record), (b) the action runs: graduate delivers the STORED preview set to the hub's contribution lane, then marks the item
 * graduated (graduateItem takes no set: it only marks the ledger); archive sets stage archived; reassign assigns with the feature
 * cascade to every open child task, (c) the request is marked approved. The caller emits `work-request-changed`.
 * One pending request per item. No expiry.
 */
import { createSyncFilePort, type SyncFilePort } from "../../ports/sync-files.js";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { loadWorkState } from "@wolfpack/kb-store/client";
import { type WorkItem } from "@wolfpack/kb-core";
import { contentHash, type KbRoots } from "@wolfpack/kb-store/shared";
import {
  type V1ErrorCode,
  LOG_FULL,
  capSummary,
  migrateConflictPayload,
  type ConflictPayload,
  type ApprovalAuditLine,
  type ApprovalRequest,
  type CreateApprovalRequestBody,
  type DirectGraduateBody,
  type DirectGraduateResponse,
  type MessageApprovalRequest,
  type WorkApprovalRequest,
  type GraduationContribution,
} from "@wolfpack/protocol";
import { ContributionError, stageContributions, storeContribution, syncContributionDirs, type StagedContributions } from "../contributions/contributions.js";
import { HubError } from "../../server/errors.js";
import {
  applyBatch,
  applyOps,
  applyPatchOps,
  graduateItem,
  mapWorkError,
  normalisePatch,
  replaceRecordIfUnchanged,
  WORK_STORE_PERMISSION_DENIED,
  WORK_STORE_READ_ONLY,
} from "./work-writes.js";
import { probeWorkStore } from "./work-store-probe.js";
import { type WorkIdempotency } from "./work-idempotency.js";
import { workEtag } from "./work-reads.js";

export const approvalsFile = (dataDir: string): string => join(dataDir, "link", "work-approvals.json");

export interface ApprovalDeps {
  /** The disk access (default: the real sync file port). */
  files?: SyncFilePort;
  /** Replaces the archive write of a graduation (a test seam to force a failure). */
  archive?: (roots: KbRoots, id: string) => void;
  roots: KbRoots;
  dataDir: string;
  /** Librarian inbox root the stored graduation set is delivered into (as for POST /v1/contributions). */
  inboxRoot?: string;
  now?: () => Date;
  /** Where a conflict card stores the final answer of the held write (approve: the applied result, reject: a terminal 409). */
  idempotency?: WorkIdempotency;
  /** A Record line was added to this item by an approved conflict card (the console is told, as for a live PATCH). */
  /** Is this an active wolf the hub knows (reassign target)? */
  knownWolf: (name: string) => boolean;
  /** A graduation set was delivered to the curator inbox (the live map flies it from the feature to Home). Best effort. */
  onGraduated?: (g: { workId: string; domain: string; wolf: string; denTopicIds: string[] }) => void;
}

/** The tidied Record a graduation preview held back (F9d): replaced at approval only when the Record still hashes to `recordHash`. */
export interface PendingTidy {
  recordHash: string;
  record: string;
}

export interface Decider {
  /** The deciding actor (operator id) and the device (token id). */
  actor: string;
  device: string;
}

export function createApprovalStore(d: ApprovalDeps) {
  const files = d.files ?? createSyncFilePort();
  const file = approvalsFile(d.dataDir);
  const now = d.now ?? (() => new Date());
  const load = (): ApprovalRequest[] => {
    const text = files.read(file);
    if (text === undefined) return [];
    const parsed = JSON.parse(text) as { requests?: ApprovalRequest[] };
    // A conflict card stored in the pre-F7-3 shape is read as the current one (the file keeps the old shape until the next save).
    return (parsed.requests ?? []).map((r) =>
      r.kind === "conflict" && r.conflict
        ? { ...r, conflict: migrateConflictPayload(r.conflict, { wolf: r.requestedBy.wolf, workId: r.workId, raisedAt: r.requestedAt }) }
        : r,
    );
  };
  const save = (requests: ApprovalRequest[]): void => {
    files.ensureDir(dirname(file));
    const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
    files.writeWithMode(tmp, JSON.stringify({ requests }, null, 1), 0o600);
    files.rename(tmp, file);
  };
  const itemOf = (id: string): WorkItem => {
    const item = loadWorkState(d.roots).get(id as WorkItem["id"]);
    if (!item) throw new HubError("not_found", `Work item not found: ${id}`);
    return item;
  };

  /**
   * The shared graduate action (request approval and the direct path): deliver the set, mark graduated, run `afterSend` (the direct
   * path writes its audit line here: only once delivery succeeded, and before the archive closes the Record), then archive deepest
   * first. `resume` is a retry of a half-finished graduation (marked graduated, never archived): the set was already delivered, so
   * only the archive runs.
   */
  const sendAndArchive = (
    workId: string,
    wolf: string,
    item: { domain: unknown },
    contributions: GraduationContribution[],
    at: string,
    toArchive: string[],
    tag: string,
    resume = false,
    afterSend?: () => void,
    staged?: StagedContributions & { at?: string },
  ): void => {
    if (!resume) {
      deliverContributions(d, wolf, item, contributions, at, staged);
      try {
        d.onGraduated?.({ workId, domain: String(item.domain), wolf, denTopicIds: contributions.map((c) => c.id) });
      } catch {
        /* the map event never blocks a graduation */
      }
      graduateItem(d.roots, workId);
    }
    afterSend?.();
    // One batch = one ledger append and one fsync for the whole subtree. All or nothing: if any item refuses, nothing was written and the
    // per-item loop below runs, so a refusing descendant is still skipped while the rest archive.
    if (!d.archive && toArchive.length > 1) {
      // A throw BEFORE the ledger append (a descendant's guard refused while the batch was staged in memory; afterStaged not reached) wrote nothing: fall back.
      // A throw after staging (the append or what follows it) may have written: never fall back, it would archive twice or hide a real store failure.
      let batchStaged = false;
      try {
        applyBatch(
          d.roots,
          toArchive.map((id) => ({ id, ops: [{ op: "archive" as const }] })),
          {
            afterStaged: () => {
              batchStaged = true;
            },
          },
        );
        return;
      } catch (e) {
        if (batchStaged) throw e;
        console.warn(`[work-approvals] ${tag}: batch archive refused, archiving one by one: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    for (const id of toArchive) {
      try {
        const arch = () => (d.archive ? d.archive(d.roots, id) : void applyOps(d.roots, id, [{ op: "archive" }]));
        try {
          arch();
        } catch (e1) {
          if (id !== workId || e1 instanceof HubError) throw e1; // a guard refusal is deterministic: no retry
          arch(); // the item's own archive: one retry before giving up
        }
      } catch (e) {
        // A descendant that refuses (guard error) is skipped; the rest, and the item, still archive.
        if (id === workId) throw e;
        console.warn(`[work-approvals] ${tag}: could not archive ${id}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  };

  /** The guarded Record replace at the owner's approval: a note for the audit line; never throws and never blocks the graduation. */
  const applyTidy = (workId: string, tidy: PendingTidy | undefined): string => {
    if (!tidy) return "";
    try {
      const r = replaceRecordIfUnchanged(d.roots, workId, tidy.recordHash, tidy.record);
      return r.applied ? "; Record tidied" : `; Record kept as it was (${r.reason === "changed" ? "it changed since the preview" : r.reason})`;
    } catch {
      return "; Record kept as it was (the tidy could not be written)";
    }
  };

  const CODE_STATUS: Partial<Record<V1ErrorCode, number>> = { not_found: 404, invalid_request: 400, forbidden: 403, conflict: 409 };
  /**
   * Keep mine, inside the write queue. EXACTLY ONCE: (1) an answer already stored for this actor+key means it was applied (or decided): never
   * apply again; (2) the card is saved `applying` BEFORE the write, so a crash between the write and the stored answer cannot apply it twice:
   * a re-approve of an `applying` card with no stored answer is refused (409 invalid_request) and the owner rejects it after checking the item.
   * RESIDUAL WINDOW: that crash leaves the card pending+applying until the owner rejects it (the write may or may not have landed).
   * A gone item, or a write that fails for good, stores a terminal answer for the key and closes the card (rejected, with the reason),
   * so the machine's held item always ends up in rejected/. A store that is read-only or unwritable is transient: nothing is stored, the card stays pending.
   * The assignee gate is NOT re-run: the owner's approval is the authority. The write is attributed to the requesting wolf (feature cascades
   * limited to what it holds), tells the console like the live PATCH, and leaves a Record audit line like the other kinds.
   */
  /** The approval's Record audit line is best effort: a full Record (log_full) must never block a graduate, archive or conflict approval. The request itself keeps the decision. */
  const auditLine = (workId: string, line: { at: string; src: string; kind: string; text: string; ids: string[] }): void => {
    try {
      applyOps(d.roots, workId, [{ op: "recordAppend", lines: [line] }]);
    } catch (e) {
      if (e instanceof HubError && e.details?.code === LOG_FULL) return;
      throw e;
    }
  };
  const approveConflict = (all: ApprovalRequest[], req: WorkApprovalRequest, by: Decider): WorkApprovalRequest => {
    const c = req.conflict!;
    const at = now().toISOString();
    const decided = (status: "approved" | "rejected", reason?: string): WorkApprovalRequest => {
      const done: WorkApprovalRequest = { ...req, status, decidedAt: at, decidedBy: { device: by.device, actor: by.actor }, ...(reason ? { reason } : {}) };
      delete done.applying;
      save(all.map((r) => (r.id === req.id ? done : r)));
      return done;
    };
    const stored = d.idempotency?.get(c.scope);
    if (stored)
      return decided(stored.status >= 200 && stored.status < 300 ? "approved" : "rejected", stored.status >= 300 ? "the key was already answered" : undefined);
    if (req.applying)
      throw new HubError(
        "invalid_request",
        `request ${req.id}: an earlier approve may have been applied before the hub stopped; check the item, then reject this card to close it`,
      );
    const terminal = (status: number, error: string, code: V1ErrorCode, details?: Record<string, unknown>): WorkApprovalRequest => {
      d.idempotency?.add(c.scope, {
        status,
        body: {
          error: {
            code,
            message: error,
            ...(status === 409 ? { details: { ...details, requestId: req.id, status: "rejected" } } : details ? { details } : {}),
          },
        },
        hash: c.hash,
      });
      return decided("rejected", error);
    };
    const item = loadWorkState(d.roots).get(req.workId as never);
    if (!item) return terminal(404, `Work item not found: ${req.workId}`, "not_found");
    probeWorkStore(d.roots, String(item.domain)); // transient: throws, nothing stored, the card stays pending
    save(all.map((r) => (r.id === req.id ? { ...req, applying: true } : r)));
    let auditedFirst = false;
    const audit = (text: string): void => {
      if (!loadWorkState(d.roots).get(req.workId as never)?.archived) auditLine(req.workId, { at, src: "approval", kind: "decision", text, ids: [req.id] });
    };
    try {
      const q = c.card.queued;
      const isRecord = c.card.outboxType === "record";
      const ops = normalisePatch(
        (isRecord ? { op: "recordAppend", lines: (q.body as { lines: never }).lines, group: (q.body as { group?: never }).group } : q.body) as never,
      );
      // The Record audit line is written AFTER the queued write succeeded, so a refused write never leaves an "Approved" line. The exception is an archive,
      // which closes the Record: its line goes first, and a failure appends "did not apply" (an archived item has no open Record, so it is skipped there).
      const auditText = `Approved by ${by.actor} on device ${by.device} at ${at}: conflict (${req.id}), kept the queued write of ${req.requestedBy.wolf}`;
      const archives = ops.some((o) => o.op === "archive");
      auditedFirst = archives;
      if (archives) audit(auditText);
      const v1 = q.path.startsWith("/v1/work/");
      const recordAdded = { count: 0 };
      const applied = isRecord
        ? undefined
        : applyPatchOps(d.roots, req.workId, ops, {
            holder: req.requestedBy.wolf,
            knownWolf: (n) => {
              if (!d.knownWolf(n))
                throw new HubError("invalid_request", `unknown assignee ${JSON.stringify(n).slice(0, 80)}: not an active wolf known to this hub`);
            },
          });
      if (isRecord) applyOps(d.roots, req.workId, ops, {}, { recordAdded });
      if (!archives) audit(auditText);
      // The stored answer has the shape of the live route it replays: /v1/work answers `{item, etag}` or `{ok, etag, added}`; the legacy proxy answers the apply result.
      const answer = isRecord
        ? { ok: true as const, etag: workEtag(d.roots, req.workId)!, added: recordAdded.count }
        : v1
          ? { item: applied!.item, etag: workEtag(d.roots, req.workId) }
          : applied!;
      d.idempotency?.add(c.scope, { status: 200, body: answer, hash: c.hash });
      return decided("approved");
    } catch (e) {
      const err = e instanceof HubError ? e : mapWorkError(e, { write: true });
      const typed = err.details?.code;
      if (auditedFirst && typed !== WORK_STORE_READ_ONLY && typed !== WORK_STORE_PERMISSION_DENIED) {
        try {
          audit(`Approval ${req.id} did not apply: ${err.message.slice(0, 160)}`);
        } catch {
          /* best effort: the card is rejected either way */
        }
      }
      if (typed === WORK_STORE_READ_ONLY || typed === WORK_STORE_PERMISSION_DENIED) {
        save(all); // nothing was written: back to plain pending
        throw err;
      }
      return terminal(CODE_STATUS[err.code] ?? 400, err.message, err.code, err.details?.reason ? { reason: err.details.reason } : undefined);
    }
  };

  const GONE = "target gone: the work item no longer exists";
  /** Close (rejected, with the reason) the pending non-conflict requests whose item is gone; `all` is saved when any closes. */
  const closeGone = (all: ApprovalRequest[], only?: string): WorkApprovalRequest[] => {
    const items = loadWorkState(d.roots);
    const at = now().toISOString();
    const closed = all
      .filter(
        (r): r is WorkApprovalRequest =>
          r.status === "pending" && r.kind !== "conflict" && r.kind !== "message" && (only === undefined || r.id === only) && !items.has(r.workId as never),
      )
      .map((r): WorkApprovalRequest => ({ ...r, status: "rejected", decidedAt: at, decidedBy: { device: "hub", actor: "hub" }, reason: GONE }));
    if (closed.length) save(all.map((r) => closed.find((c) => c.id === r.id) ?? r));
    return closed;
  };

  const store = {
    /** Inside the write queue (or before the hub serves). Closes every open request whose work item is gone; returns the closed ones. */
    closeOrphans(): WorkApprovalRequest[] {
      return closeGone(load());
    },
    list(q: { status?: string; workId?: string } = {}): ApprovalRequest[] {
      return load().filter((r) => (q.status === undefined || r.status === q.status) && (q.workId === undefined || r.workId === q.workId));
    },
    get(rid: string): ApprovalRequest {
      const r = load().find((x) => x.id === rid);
      if (!r) throw new HubError("not_found", `approval request not found: ${rid}`);
      return r;
    },
    /** Inside the write queue. */
    create(workId: string, body: CreateApprovalRequestBody, requestedBy: { wolf: string; thread?: string }): WorkApprovalRequest {
      if ((body.kind as string) === "conflict") throw new HubError("invalid_request", "a conflict card is filed by the hub, not by a request");
      const item = itemOf(workId);
      const all = load();
      // Conflict cards do not take the item's one-pending-request slot (several can be pending per item, one per actor+key).
      const pending = all.find((r) => r.workId === workId && r.status === "pending" && r.kind !== "conflict");
      if (pending)
        throw new HubError("conflict", `work item ${workId} already has a pending approval request (${pending.id})`, {
          requestId: pending.id,
          reason: "request_pending",
        });
      if (body.kind === "graduate" && !body.preview)
        throw new HubError("invalid_request", "a graduate request needs the preview (the distilled contribution set)");
      if (body.kind === "reassign") {
        if (!body.target) throw new HubError("invalid_request", "a reassign request needs a target wolf");
        if (!d.knownWolf(body.target))
          throw new HubError("invalid_request", `unknown assignee ${JSON.stringify(body.target).slice(0, 80)}: not an active wolf known to this hub`);
      }
      if (body.kind === "graduate" && item.graduated && item.archived === true) throw new HubError("invalid_request", `${workId} is already graduated`);
      if (body.kind === "archive" && item.archived === true) throw new HubError("invalid_request", `${workId} is already archived`);
      probeWorkStore(d.roots, String(item.domain));
      const req: WorkApprovalRequest = {
        id: `req-${randomBytes(4).toString("hex")}`,
        workId,
        kind: body.kind,
        requestedBy: { wolf: requestedBy.wolf, ...(requestedBy.thread ? { thread: requestedBy.thread } : {}) },
        requestedAt: now().toISOString(),
        preview: body.kind === "graduate" ? (body.preview ?? null) : null,
        target: body.kind === "reassign" ? (body.target ?? null) : null,
        status: "pending",
      };
      save([...all, req]);
      return req;
    },
    /** Inside the write queue. The request of a wolf message; `services/messages` files one per message. */
    fileMessage(message: Pick<MessageApprovalRequest, "messageId" | "from" | "to" | "text">, thread?: string): MessageApprovalRequest {
      const req: MessageApprovalRequest = {
        id: `req-${randomBytes(4).toString("hex")}`,
        kind: "message",
        ...message,
        requestedBy: { wolf: message.from, ...(thread ? { thread } : {}) },
        requestedAt: now().toISOString(),
        preview: null,
        target: null,
        status: "pending",
      };
      save([...load(), req]);
      return req;
    },
    /** Inside the write queue, from `decideMessage` only. Closes a pending message request; undefined when it is not pending. */
    settleMessage(rid: string, status: "approved" | "rejected", by: Decider, at: string, reason?: string): MessageApprovalRequest | undefined {
      const all = load();
      const req = all.find((r) => r.id === rid);
      if (req?.kind !== "message" || req.status !== "pending") return undefined;
      const done: MessageApprovalRequest = {
        ...req,
        status,
        decidedAt: at,
        decidedBy: { device: by.device, actor: by.actor },
        ...(reason ? { reason } : {}),
      };
      save(all.map((r) => (r.id === rid ? done : r)));
      return done;
    },
    /**
     * Inside the write queue. Put a message request back to pending when the HUB closed it: a rolled-back hub's `closeOrphans` rejects any
     * request without a work item, and that is nobody's decision. Returns any other request as it is.
     */
    reopenMessage(req: MessageApprovalRequest): MessageApprovalRequest {
      // Every owner decision is stamped with the owner's token; only the hub's own closing says "hub".
      if (req.status !== "rejected" || req.decidedBy?.device !== "hub" || req.decidedBy.actor !== "hub") return req;
      const open: MessageApprovalRequest = { ...req, status: "pending" };
      delete open.decidedAt;
      delete open.decidedBy;
      delete open.reason;
      save(load().map((r) => (r.id === req.id ? open : r)));
      return open;
    },
    /**
     * Inside the write queue. The hub files a conflict card for a replayed write with a stale If-Match (work-wolfpack-QH2OaKS).
     * The same scope (actor + key) with a pending card returns that card: no second card. A card takes no one-pending-request slot: another
     * key gets its own card, and graduate/archive/reassign requests are not blocked by it.
     */
    fileConflict(workId: string, conflict: ConflictPayload, requestedBy: { wolf: string }): WorkApprovalRequest {
      const all = load();
      const same = all.find((r): r is WorkApprovalRequest => r.kind === "conflict" && r.status === "pending" && r.conflict?.scope === conflict.scope);
      if (same) return same;
      probeWorkStore(d.roots, String(itemOf(workId).domain));
      const req: WorkApprovalRequest = {
        id: `req-${randomBytes(4).toString("hex")}`,
        workId,
        kind: "conflict",
        requestedBy: { wolf: requestedBy.wolf },
        requestedAt: now().toISOString(),
        preview: null,
        target: null,
        status: "pending",
        conflict,
      };
      save([...all, req]);
      return req;
    },
    /** Before the write queue: stage the contribution files of a direct graduation (see `stageGraduationDelivery`). Never throws; undefined when there is nothing to stage. */
    async stageDirect(workId: string, body: DirectGraduateBody, fallbackWolf: string): Promise<(StagedContributions & { at: string }) | undefined> {
      try {
        const item = loadWorkState(d.roots).get(workId as WorkItem["id"]);
        if (!item || !body.contributions.length || (item.graduated && !item.archived)) return undefined;
        return await stageGraduationDelivery(d, body.wolf ?? (String(item.assignee ?? "") || fallbackWolf), item, body.contributions, now().toISOString());
      } catch {
        return undefined;
      }
    },
    /** Before the write queue: stage the contribution files of a pending graduate request. */
    async stageRequest(rid: string): Promise<(StagedContributions & { at: string }) | undefined> {
      try {
        const req = load().find((r) => r.id === rid);
        const contributions = req?.kind === "graduate" && req.status === "pending" ? (req.preview?.contributions ?? []) : [];
        const item = req ? loadWorkState(d.roots).get(req.workId as WorkItem["id"]) : undefined;
        if (!req || !item || !contributions.length || (item.graduated && !item.archived)) return undefined;
        return await stageGraduationDelivery(d, req.requestedBy.wolf, item, contributions, now().toISOString());
      } catch {
        return undefined;
      }
    },
    /** Inside the write queue. The owner already approved (card pick, Graduate button): the approval is recorded inline, no request exists. */
    graduateDirect(
      workId: string,
      body: DirectGraduateBody,
      by: Decider,
      fallbackWolf: string,
      tidy?: PendingTidy,
      staged?: StagedContributions & { at?: string },
    ): { done: DirectGraduateResponse; closed: WorkApprovalRequest[] } {
      const item = itemOf(workId);
      // Graduated AND archived is done. Graduated but not archived is a half-finished earlier try (the archive failed): resume it.
      const resume = !!item.graduated && !item.archived;
      if (item.graduated && !resume) throw new HubError("invalid_request", `${workId} is already graduated`);
      if (item.archived === true) throw new HubError("invalid_request", `${workId} is already archived`);
      probeWorkStore(d.roots, String(item.domain));
      const at = now().toISOString();
      const toArchive = archiveOrder(d.roots, workId);
      const sent = resume ? 0 : body.contributions.length;
      const summary = (body.summary ? `; summary: ${capSummary(body.summary)}` : "") + (resume ? "" : applyTidy(workId, tidy));
      // The audit line is written AFTER delivery succeeded (so a failed send leaves no "Approved" claim in the Record) and BEFORE the
      // archive (archiving closes the Record). A resumed try says so instead of repeating the send.
      const audit = (): void => {
        const text = resume
          ? `Archive resumed by ${by.actor} on device ${by.device} at ${at} via ${body.via}: graduate (direct), the set was already sent, archived ${toArchive.length}`
          : `Approved by ${by.actor} on device ${by.device} at ${at} via ${body.via}: graduate (direct), sent: ${sent} contributions, archived ${toArchive.length}${summary}`;
        auditLine(workId, { at, src: "approval", kind: "decision", text, ids: [] });
      };
      const wolf = body.wolf ?? (String(item.assignee ?? "") || fallbackWolf);
      sendAndArchive(workId, wolf, item, body.contributions, at, toArchive, `direct ${workId}`, resume, audit, staged);
      // The item is graduated: any pending graduate request for it is moot (approving it later would send the set twice). Close it as rejected, with the reason.
      const all = load();
      const closed = all
        .filter((r): r is WorkApprovalRequest => r.workId === workId && r.kind === "graduate" && r.status === "pending")
        .map((r): WorkApprovalRequest => ({
          ...r,
          status: "rejected",
          decidedAt: at,
          decidedBy: { device: by.device, actor: by.actor },
          reason: "superseded: the owner graduated the item directly",
        }));
      if (closed.length) save(all.map((r) => closed.find((c) => c.id === r.id) ?? r));
      return {
        done: {
          itemId: workId,
          domain: String(item.domain),
          sent,
          archived: toArchive.length,
          via: body.via,
          approvedBy: { actor: by.actor, device: by.device, at },
        },
        closed,
      };
    },
    /** Inside the write queue. Returns the approved request. */
    approve(rid: string, by: Decider, staged?: StagedContributions & { at?: string }): WorkApprovalRequest {
      const all = load();
      const req = all.find((r) => r.id === rid);
      if (!req) throw new HubError("not_found", `approval request not found: ${rid}`);
      if (req.status !== "pending") throw new HubError("invalid_request", `request ${rid} is already ${req.status}`);
      if (req.kind === "conflict") return approveConflict(all, req, by);
      if (req.kind === "message") throw new HubError("invalid_request", `request ${rid} is decided through its message`);
      if (req.kind === "tool_call") throw new HubError("invalid_request", `request ${rid} is a tool call, which this hub cannot decide`);
      if (closeGone(all, rid).length) throw new HubError("not_found", `request ${rid} closed: ${GONE} (${req.workId})`);
      const item = itemOf(req.workId);
      probeWorkStore(d.roots, String(item.domain));
      const at = now().toISOString();
      if (req.kind === "graduate" && item.graduated && item.archived === true) {
        // A stale request: the item was graduated another way. Close it (kept rejected, with the reason) so it is not left pending, then refuse.
        save(
          all.map((r) =>
            r.id === rid
              ? {
                  ...req,
                  status: "rejected" as const,
                  decidedAt: at,
                  decidedBy: { device: by.device, actor: by.actor },
                  reason: "superseded: the item was already graduated",
                }
              : r,
          ),
        );
        throw new HubError("invalid_request", `${req.workId} is already graduated`);
      }
      const resume = req.kind === "graduate" && !!item.graduated && !item.archived;
      const tidyNote = req.kind === "graduate" && !resume ? applyTidy(req.workId, req.preview?.tidy) : "";
      const contributions: GraduationContribution[] = req.kind === "graduate" ? (req.preview?.contributions ?? []) : [];
      // Graduating archives the item and every descendant not archived yet (the retired direct path did the same). Deepest first, so a parent never archives before its children.
      const toArchive = req.kind === "graduate" ? archiveOrder(d.roots, req.workId) : [];
      const outcome =
        req.kind === "graduate"
          ? resume
            ? `the set was already sent, archived ${toArchive.length}`
            : `sent: ${contributions.length} contributions, archived ${toArchive.length}${tidyNote}`
          : req.kind === "archive"
            ? "archived"
            : `assignee ${req.target}`;
      const audit: ApprovalAuditLine = { requestId: rid, kind: req.kind, actor: by.actor, device: by.device, at, outcome };
      // (a) The audit line, BEFORE the action: archiving closes the Record.
      auditLine(req.workId, {
        at,
        src: "approval",
        kind: "decision",
        text: `${resume ? "Archive resumed by" : "Approved by"} ${audit.actor} on device ${audit.device} at ${at}: ${req.kind} (${rid}), ${outcome}`,
        ids: [rid],
      });
      // (b) The action.
      if (req.kind === "graduate") {
        // The same retry guard as the direct path: marked graduated but never archived means the set already went out.
        sendAndArchive(req.workId, req.requestedBy.wolf, item, contributions, at, toArchive, rid, resume, undefined, staged);
      } else if (req.kind === "archive") {
        applyOps(d.roots, req.workId, [{ op: "archive" }]);
      } else {
        if (!d.knownWolf(req.target!))
          throw new HubError("invalid_request", `unknown assignee ${JSON.stringify(req.target).slice(0, 80)}: not an active wolf known to this hub`);
        applyOps(d.roots, req.workId, [{ op: "assign", to: req.target! }]);
      }
      // (c) Mark it.
      const done: WorkApprovalRequest = { ...req, status: "approved", decidedAt: at, decidedBy: { device: by.device, actor: by.actor } };
      save(all.map((r) => (r.id === rid ? done : r)));
      return done;
    },
    /** Inside the write queue. */
    reject(rid: string, by: Decider, reason?: string): WorkApprovalRequest {
      const all = load();
      const req = all.find((r) => r.id === rid);
      if (!req) throw new HubError("not_found", `approval request not found: ${rid}`);
      if (req.status !== "pending") throw new HubError("invalid_request", `request ${rid} is already ${req.status}`);
      if (req.kind === "message") throw new HubError("invalid_request", `request ${rid} is decided through its message`);
      if (req.kind === "tool_call") throw new HubError("invalid_request", `request ${rid} is a tool call, which this hub cannot decide`);
      // A conflict card stays decidable even when its item is gone, so the store probe is for the other kinds only.
      if (req.kind !== "conflict" && closeGone(all, rid).length) throw new HubError("not_found", `request ${rid} closed: ${GONE} (${req.workId})`);
      if (req.kind !== "conflict") probeWorkStore(d.roots, String(itemOf(req.workId).domain));
      const done: WorkApprovalRequest = {
        ...req,
        status: "rejected",
        decidedAt: now().toISOString(),
        decidedBy: { device: by.device, actor: by.actor },
        ...(reason ? { reason } : {}),
      };
      // Keep theirs: the key's final answer is a terminal 409, so the machine moves the held item to rejected/ and never re-applies it.
      if (req.kind === "conflict")
        d.idempotency?.add(req.conflict!.scope, {
          status: 409,
          body: {
            error: {
              code: "conflict",
              message: "the owner kept the other version; this write was not applied",
              details: { requestId: rid, status: "rejected" },
            },
          },
          hash: req.conflict!.hash,
        });
      save(all.map((r) => (r.id === rid ? done : r)));
      return done;
    },
  };
  return store;
}

/** The item and its not-yet-archived descendants, children before parents (post-order). */
function archiveOrder(roots: KbRoots, rootId: string): string[] {
  const items = [...loadWorkState(roots).values()] as Array<{ id: unknown; partOf?: unknown; archived?: boolean }>;
  const childrenOf = new Map<string, string[]>();
  for (const c of items) if (c.partOf) childrenOf.set(String(c.partOf), [...(childrenOf.get(String(c.partOf)) ?? []), String(c.id)]);
  const archivedOf = new Map(items.map((i) => [String(i.id), i.archived === true]));
  const out: string[] = [];
  const seen = new Set<string>();
  const walk = (id: string): void => {
    if (seen.has(id)) return;
    seen.add(id);
    for (const c of childrenOf.get(id) ?? []) walk(c);
    if (!archivedOf.get(id)) out.push(id);
  };
  walk(rootId);
  return out;
}

function contributionJsons(wolf: string, item: { domain: unknown }, contributions: GraduationContribution[], at: string): Record<string, unknown>[] {
  const submitted = at.slice(0, 16).replace("T", " ");
  return contributions.map((c) => ({
    from: wolf,
    denTopicId: c.id,
    change: c.target ? "merge" : "create",
    contentHash: contentHash(c.body),
    prevHash: null,
    domainHint: String(item.domain),
    summary: c.summary,
    submitted,
    body: c.body,
  }));
}

/**
 * Before the write queue: write and fsync the set's contribution files off the event loop, so the synchronous write only renames them.
 * Pass the result to `graduateDirect` / `approve` and call `discard()` when the write is over (it removes whatever was not consumed).
 */
export async function stageGraduationDelivery(
  d: Pick<ApprovalDeps, "dataDir" | "inboxRoot">,
  wolf: string,
  item: { domain: unknown },
  contributions: GraduationContribution[],
  at: string,
): Promise<StagedContributions & { at: string }> {
  // `at` is stamped into the file text: the write must use THIS `at` (see deliverContributions), or the texts differ at a minute boundary and the fast path silently misses.
  return {
    at,
    ...(await stageContributions(
      d.dataDir,
      { id: "owner", kind: "operator" },
      contributionJsons(wolf, item, contributions, at).map((json) => ({ json, text: JSON.stringify(json) }) as never),
      d.inboxRoot,
    )),
  };
}

/** The stored preview set goes to the hub's contribution lane under the requesting wolf (the lane its own confirm would have used). */
function deliverContributions(
  d: ApprovalDeps,
  wolf: string,
  item: { domain: unknown },
  contributions: GraduationContribution[],
  at: string,
  staged?: StagedContributions & { at?: string },
): void {
  const pendingDirSync = new Set<string>(); // one lane-dir fsync for the whole set, not one per file
  try {
    for (const json of contributionJsons(wolf, item, contributions, staged?.at ?? at)) {
      try {
        storeContribution(d.dataDir, { id: "owner", kind: "operator" }, { json, text: JSON.stringify(json) } as never, d.inboxRoot, undefined, undefined, {
          pendingDirSync,
          ...(staged ? { files: staged.files } : {}),
        });
      } catch (e) {
        if (e instanceof ContributionError) throw new HubError(e.code, e.message, e.details);
        throw e;
      }
    }
  } finally {
    staged?.discard();
    syncContributionDirs(pendingDirSync);
  }
}

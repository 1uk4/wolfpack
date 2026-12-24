/** Work-write wiring: body reader, idempotent keyed writes, approvals, observations and the conflict card helpers (moved verbatim out of createHubServer). */
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { OWNER_ASSIGNEE, REPLAY_HEADER, type Actor, type ConflictPayload } from "@wolfpack/protocol";
import { loadWorkState } from "@wolfpack/kb-store/client";
import type { KbRoots } from "@wolfpack/kb-store/shared";
import { HubError, v1Error } from "./errors.js";
import { contributionsRoot } from "../ports/layout.js";
import { sweepStagedContributions } from "../services/contributions/contributions.js";
import { createWorkWriter } from "../services/work/work-writes.js";
import { createApprovalStore } from "../services/work/work-approvals.js";
import { createWorkObservationStore } from "../services/work/work-observations.js";
import { IDEMPOTENCY_MISMATCH_MESSAGE, WorkIdempotency, idempotencyKeyOf, requestHash } from "../services/work/work-idempotency.js";
import type { ConflictCtx } from "../services/work/work-conflict.js";
import type { createRegistry } from "../services/registry/registry.js";
import type { createActivityDeriver } from "../services/activity/derive.js";
import type { createEventBus } from "../services/events/events.js";
import { TOKEN_INFO } from "./actor.js";
import { WORK_BODY_LIMIT, readJson } from "./http.js";
import type { HubOptions } from "../server.js";

export interface WireWorkDeps {
  roots: KbRoots;
  writer: ReturnType<typeof createHubWriter>;
  domainCache: Map<string, string>;
  derive: ReturnType<typeof createActivityDeriver>;
  bus: ReturnType<typeof createEventBus>;
  /** Late: the registry is built after this wiring. */
  registry: () => ReturnType<typeof createRegistry>;
  /** Late: set once the request handler (and its wolfActorFor) exists. */
  wolfActor: () => ((actor: Actor, named?: string) => Actor) | undefined;
}

export function wireWork(opts: HubOptions, d: WireWorkDeps) {
  const { roots, writer, domainCache, derive, bus } = d;
  const registry = { list: (k: "wolves") => d.registry().list(k) };
  const readBody = (req: IncomingMessage) => readJson(req, { maxBytes: WORK_BODY_LIMIT, timeoutMs: opts.bodyTimeoutMs ?? 10_000 });
  const writeWork = writer.write;
  const workIdempotency = new WorkIdempotency(join(opts.dataDir, "link", "work-idempotency.jsonl"), { now: opts.now, keepMs: opts.idempotencyKeepMs });
  /**
   * A /v1/work write that honours `Idempotency-Key` (create, single PATCH, batch, Record). Runs `fn` in the write queue: a key already seen replays the
   * FIRST answer (before If-Match is checked, so a resend after a lost ack is not a false 409); the same key with another body is 422. Only a
   * success is stored. Scope is the acting identity, as for the legacy proxy, so keys survive an export/import.
   */
  const keyedWrite = async (
    req: IncomingMessage,
    pathname: string,
    actor: Actor,
    status: number,
    raw: unknown,
    fn: (ctx: ConflictCtx) => unknown,
    gate?: () => Promise<void>,
  ): Promise<{ status: number; body: unknown }> => {
    const rawKey = idempotencyKeyOf(req.headers["idempotency-key"]);
    // A worker token acts as a wolf: the key is scoped by that wolf, not the token, so a re-paired token replays and another wolf does not.
    // The resolved wolf is the ledger author (`by`); the machine stays in `hostId` (the actor shares the token info). A wolf that cannot be
    // resolved refuses a keyed write (never the token's scope) and a write that names one; an unnamed, unkeyed write is authored by the machine as before.
    let scope: Actor = actor;
    if (TOKEN_INFO.get(actor)?.hostId) {
      const named = req.headers["x-wolf"];
      try {
        scope = d.wolfActor()!(actor, typeof named === "string" ? named : undefined);
      } catch (e) {
        if (rawKey || typeof named === "string") throw e;
      }
    }
    const key = rawKey ? JSON.stringify([scope.kind, scope.id, rawKey]) : undefined;
    const hash = requestHash(req.method ?? "", pathname, raw);
    const replayed = key !== undefined && workIdempotency.get(key) !== undefined;
    if (gate && !replayed) await gate(); // a replayed answer is returned as first given, before any gate is asked again
    return writeWork(scope, () => {
      const seen = key ? workIdempotency.get(key) : undefined;
      if (seen && seen.hash !== hash) return v1Error("idempotency_mismatch", IDEMPOTENCY_MISMATCH_MESSAGE);
      if (seen) return { status: seen.status, body: seen.body };
      const ctx: ConflictCtx = { scope: key, hash };
      const body = fn(ctx);
      if (ctx.unstored) return ctx.unstored; // a pending conflict card: returned, not stored
      if (key) workIdempotency.add(key, { status, body, hash });
      return { status, body };
    }) as Promise<{ status: number; body: unknown }>;
  };
  const workObservations = createWorkObservationStore({
    dir: join(opts.dataDir, "work-observations"),
    cap: opts.workObservationsCap,
    maxItems: opts.workObservationsMaxItems,
  });
  const knownWolfOrThrow = (n: string): void => {
    if (n !== OWNER_ASSIGNEE && !(registry.list("wolves") as { name: string; status?: string }[]).some((w) => w.name === n && w.status === "active"))
      throw new HubError("invalid_request", `unknown assignee ${JSON.stringify(n).slice(0, 80)}: not an active wolf known to this hub`);
  };
  const approvals = createApprovalStore({
    archive: opts.archiveItem,
    roots,
    dataDir: opts.dataDir,
    idempotency: workIdempotency,
    inboxRoot: opts.inboxRoot ?? contributionsRoot(opts.dataDir),
    now: () => new Date(opts.now?.() ?? Date.now()),
    onGraduated: (g) => derive.onGraduation(g),
    knownWolf: (n) =>
      n === OWNER_ASSIGNEE || (registry.list("wolves") as { name: string; status?: string }[]).some((w) => w.name === n && w.status === "active"),
  });
  void sweepStagedContributions(opts.inboxRoot ?? contributionsRoot(opts.dataDir)); // staged files a crashed hubd left behind (best effort, off the loop)
  /** Close the open requests whose item is gone (reason "target gone"), and tell the console. Never throws. */
  const sweepOrphanRequests = (): void => {
    try {
      for (const done of approvals.closeOrphans())
        bus.emit({ type: "work-request-changed", requestId: done.id, itemId: done.workId, kind: done.kind, status: done.status });
    } catch (e) {
      console.error(`hubd: orphan approval sweep failed: ${(e as Error).message}`);
    }
  };
  sweepOrphanRequests(); // once at start: requests carried over for items a cutover import dropped
  /** The domain of a work item for the typed request events (cache first, one fold otherwise). */
  const itemDomain = (id: string): string | undefined => {
    const hit = domainCache.get(id);
    if (hit) return hit;
    try {
      const d = loadWorkState(roots).get(id as never)?.domain;
      return typeof d === "string" ? d : undefined;
    } catch {
      return undefined;
    }
  };
  /** The hub files a conflict card (and tells the console) for a replayed stale write; one per idempotency scope. */
  const mismatchAnswer = v1Error("idempotency_mismatch", IDEMPOTENCY_MISMATCH_MESSAGE);
  /** What `fileStaleWrite` needs for a /v1/work write: a replay is an outbox resend (Wolfpack-Replay) by a worker token; a live write keeps the plain 409. */
  const filingFor = (req: IncomingMessage, actor: Actor, worker: boolean) => ({
    roots,
    replay: worker && req.headers[REPLAY_HEADER.toLowerCase()] === "1",
    fileConflict: fileConflictCard,
    actorId: actor.id,
    key: idempotencyKeyOf(req.headers["idempotency-key"]),
  });
  const fileConflictCard = (wid: string, c: ConflictPayload, wolf: string) => {
    const had = approvals.list({ status: "pending" }).some((r) => r.conflict?.scope === c.scope);
    const r = approvals.fileConflict(wid, c, { wolf });
    if (!had) {
      bus.emit({ type: "work-request-changed", requestId: r.id, itemId: r.workId, kind: r.kind, status: "pending" });
      bus.requestFiled(r, itemDomain(r.workId));
    }
    return r;
  };
  return {
    readBody,
    writeWork,
    workIdempotency,
    keyedWrite,
    workObservations,
    knownWolfOrThrow,
    approvals,
    sweepOrphanRequests,
    itemDomain,
    mismatchAnswer,
    filingFor,
    fileConflictCard,
  };
}

/** The work-ledger writer: stamps each ledger event with the acting token (moved verbatim out of createHubServer). */
export function createHubWriter(opts: HubOptions, d: { roots: KbRoots; writerLock: { release: () => void } }) {
  return createWorkWriter({
    roots: d.roots,
    release: () => d.writerLock.release(),
    gate: opts.writeGate,
    // Attribution lives on the ledger events themselves (by / tokenId / hostId); the old auth/attribution.jsonl side log is retired.
    stamp: (actor) => {
      const info = TOKEN_INFO.get(actor);
      // Truncated to the schema's limits so a long actor id can never make the ledger append fail validation.
      return {
        by: actor.id.slice(0, 128),
        ...(info ? { tokenId: info.tokenId.slice(0, 128), ...(info.hostId ? { hostId: info.hostId.slice(0, 64) } : {}) } : {}),
      };
    },
  });
}

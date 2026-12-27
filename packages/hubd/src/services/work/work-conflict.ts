/**
 * The hub's conflict card for a replayed stale write (F7-3, 13-console.md section 6). One builder for the legacy proxy and /v1/work, and for the hold
 * routes when F7-5 adds them: `fileStaleWrite` runs the If-Match check and, on a replay, files the card instead of failing.
 */
import { loadWorkState, resolveWorkItem } from "@wolfpack/kb-store/client";
import type { KbRoots } from "@wolfpack/kb-store/shared";
import { parseEtag, type ConflictPayload } from "@wolfpack/protocol";
import { HubError, v1Error } from "../../server/errors.js";
import { assertIfMatch, etagOfItem } from "./work-reads.js";

/** What the replayed write was: its method and path as sent, and the body the owner's approve will apply. */
export interface QueuedWrite {
  method: "POST" | "PATCH" | "PUT" | "DELETE";
  path: string;
  body: unknown;
  outboxType: "work" | "record";
}

export interface ConflictCtx {
  /** The idempotency scope and request hash the final answer is stored under. */
  scope?: string;
  hash?: string;
  /** An answer that is not final (a pending card) is returned but never stored, so the same key can get its later final answer. */
  unstored?: { status: number; body: unknown };
}

export interface ConflictFiling {
  roots: KbRoots;
  /** True when this request is an outbox replay by a worker token (Wolfpack-Replay: 1). A live write keeps the plain 412. */
  replay: boolean;
  fileConflict?: (workId: string, conflict: ConflictPayload, wolf: string) => { id: string; conflict?: { hash?: string } };
  actorId: string;
  key?: string;
  /** The raw If-Match header value, when present. */
  ifMatch?: string;
}

const buildConflictPayload = (
  roots: KbRoots,
  id: string,
  q: QueuedWrite,
  f: { key: string; scope: string; hash: string; ifMatch: string; machine: string; now?: Date },
): ConflictPayload | undefined => {
  const cur = loadWorkState(roots).get(id as never);
  if (!cur) return undefined;
  const { etag, revision } = etagOfItem(roots, cur as never);
  const slim = cur as unknown as Record<string, unknown>; // items have no `log` any more (F7-4)
  const expected = parseEtag(f.ifMatch)?.revision ?? (revision > 0 ? revision - 1 : 1);
  return {
    card: {
      kind: "conflict",
      outboxId: f.key,
      outboxType: q.outboxType,
      itemId: id,
      expectedRevision: expected,
      currentRevision: revision,
      queued: { method: q.method, path: q.path, body: q.body },
      current: slim,
      machine: f.machine,
      raisedAt: (f.now ?? new Date()).toISOString(),
      resolutions: ["reapply", "discard"],
    },
    queuedIfMatch: f.ifMatch,
    currentEtag: etag,
    currentBody: resolveWorkItem(roots, String(cur.domain), id)?.body ?? null,
    idempotencyKey: f.key,
    scope: f.scope,
    hash: f.hash,
  };
};

/**
 * Check `If-Match` for one queued write. Fresh: returns false and the caller goes on. Stale on a replay: files the card (one per scope), sets
 * `ctx.unstored` to the pending 409 (or 422 when the pending card belongs to another body) and returns true; the caller returns null and
 * applies nothing. Stale and live: the plain 412 `precondition_failed` rethrown.
 */
export function fileStaleWrite(
  f: ConflictFiling,
  ctx: ConflictCtx,
  id: string,
  q: QueuedWrite,
  mismatch: { status: number; body: unknown },
  ifMatch: string | undefined,
  index?: number,
): boolean {
  try {
    assertIfMatch(f.roots, id, ifMatch);
    return false;
  } catch (e) {
    if (!(e instanceof HubError) || e.code !== "precondition_failed") throw e;
    const batch: Record<string, string> = index === undefined ? {} : { index: String(index), id };
    const plain =
      index === undefined ? e : new HubError("precondition_failed", `${e.message} (op ${index}); no op was applied`, { ...(e.details ?? {}), ...batch });
    if (!f.replay || !ctx.scope || !ctx.hash || !f.key || !ifMatch || !f.fileConflict) throw plain;
    const payload = buildConflictPayload(f.roots, id, q, { key: f.key, scope: ctx.scope, hash: ctx.hash, ifMatch, machine: f.actorId });
    if (!payload) throw plain;
    const card = f.fileConflict(id, payload, f.actorId);
    // A pending card found by scope belongs to the FIRST body: the same key with another body is the same 422 as the stored path.
    if (card.conflict?.hash && card.conflict.hash !== ctx.hash) {
      ctx.unstored = mismatch;
      return true;
    }
    ctx.unstored = v1Error("conflict", `work item ${id} changed since this write was queued; the owner has been asked which version to keep`, {
      etag: payload.currentEtag,
      requestId: card.id,
      status: "pending",
      ...batch,
    });
    return true;
  }
}

/** Delivery: results and questions go to the parent as steer messages; the outbox is flushed, drained and retried here. */
import { dropStaleMergeNotices } from "./store/child-outbox.js";
import type { ChildRecord, Delivery } from "./store/subagent-store.js";
import { type ChildCtx } from "./child-ctx.js";

/** Deliveries held back for a busy parent (or one with an unanswered card) go out when its turn ends. */
export function watchParent(ctx: ChildCtx, parentId: string): void {
  if (ctx.parentWatch.has(parentId)) return;
  const parent = ctx.port.thread(parentId);
  if (!parent) return;
  ctx.parentWatch.set(
    parentId,
    parent.observe((ev) => {
      if (ev.type === "turn-end") flush(ctx, parentId);
    }),
  );
}

/** The parent was stopped: what waits for it must not start it again. */
export function holdDeliveries(ctx: ChildCtx, parentId: string): void {
  setHeld(ctx, parentId, true);
}

/** The parent got another turn: what was held goes out when that turn ends. */
export function releaseDeliveries(ctx: ChildCtx, parentId: string): void {
  setHeld(ctx, parentId, false);
}

function setHeld(ctx: ChildCtx, parentId: string, held: boolean): void {
  let changed = false;
  for (const rec of ctx.records) {
    if (rec.parentThreadId !== parentId) continue;
    for (const d of rec.outbox) {
      if (!!d.held === held) continue;
      if (held) d.held = true;
      else delete d.held;
      changed = true;
    }
  }
  if (changed) ctx.persist();
}

/** Tell the parent something about a child (exactly once, in order, like a result). */
export function tell(ctx: ChildCtx, rec: ChildRecord, text: string): void {
  ctx.outbox.add(rec, text);
  ctx.persist();
  flush(ctx, rec.parentThreadId);
}

/** Deliver everything waiting for `parentId`, oldest first, one at a time. */
export function flush(ctx: ChildCtx, parentId: string): void {
  if (ctx.closed) return;
  const prev = ctx.chains.get(parentId) ?? Promise.resolve();
  ctx.chains.set(
    parentId,
    prev.then(() => drain(ctx, parentId)).catch((e) => ctx.port.onError(e)),
  );
}

async function drain(ctx: ChildCtx, parentId: string): Promise<void> {
  for (;;) {
    if (ctx.closed) return;
    if (dropStaleMergeNotices(ctx.records, parentId)) ctx.persist();
    let next: { rec: ChildRecord; d: Delivery } | undefined;
    // Held ones go out only with something newer (which starts a turn anyway), oldest first.
    let fresh = false;
    for (const rec of ctx.records) {
      if (rec.parentThreadId !== parentId) continue;
      for (const d of rec.outbox) {
        fresh ||= !d.held;
        if (!next || d.n < next.d.n) next = { rec, d };
      }
    }
    if (!next || !fresh) return;
    const parent = ctx.port.thread(parentId);
    // Registered but not attached (it failed at boot): keep the outbox, deliver once it attaches.
    if (!parent && ctx.port.knownThread(parentId)) return;
    if (!parent) {
      // The parent is unknown to wolfd: nobody can take these. Say so and drop them.
      for (const rec of ctx.records) {
        if (rec.parentThreadId !== parentId) continue;
        for (const d of rec.outbox) {
          ctx.log.append(rec.id, "system", "parent", "error", `undeliverable: parent thread ${parentId} is gone`);
          ctx.port.onError(new Error(`subagent ${rec.id}: delivery ${d.id} dropped, parent ${parentId} is gone`));
        }
        rec.outbox = [];
      }
      ctx.persist();
      return;
    }
    // A finished loop run takes no more input: the report stays in the outbox.
    if (parent.summary.kind === "loop" && parent.summary.closed) return;
    // Deliver only to an idle parent with no unanswered card: a steer into a running turn is not wanted, and a message
    // to an idle parent would supersede its card. Held ones go out when a turn ends (the answer to a card starts a
    // turn, so they follow it rather than interrupt it).
    if (parent.isRunning || parent.cards.pending().length > 0) return;
    // The record that takes a queued input away can follow the turn's end: no event would bring us back.
    if (parent.hasQueuedInput) return retryLater(ctx, parentId);
    const { rec, d } = next;
    // Exactly once: the id travels in the steer text. A crash after the submit but before the removal below leaves the
    // entry here; the parent already holds the id, so it is only removed.
    if (!parent.hasUserText(`[delivery ${d.id}]`)) {
      try {
        // Steer: into the parent's running turn, or, when it is idle, as the message that starts one.
        const ack = await parent.submit(`${d.text}\n\n[delivery ${d.id}]`, "steer", [], { origin: "agent", internal: true });
        // Not placed yet: held behind a card, or queued into a turn that began meanwhile, which a Stop takes back. Stay
        // pending (a retried submit finds a held copy, so it is not sent twice) until a later flush sees its marker.
        if (ack.disposition !== "started") {
          retryLater(ctx, parentId);
          return;
        }
      } catch (e) {
        ctx.port.onError(e);
        retryLater(ctx, parentId);
        return;
      }
    }
    ctx.retries.resetBackoff(parentId);
    rec.outbox = rec.outbox.filter((x) => x.n !== d.n);
    ctx.persist();
  }
}

/** A delivery failed: try this parent again after a growing delay (kept in the outbox meanwhile). */
function retryLater(ctx: ChildCtx, parentId: string): void {
  if (ctx.closed || ctx.retries.has(parentId)) return;
  ctx.retries.after(parentId, ctx.retries.backoff(parentId, ctx.opts.retryBaseMs ?? 500), () => flush(ctx, parentId));
}

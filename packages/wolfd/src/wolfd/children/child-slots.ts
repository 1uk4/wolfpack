/** Slots: the per-wolf and per-host caps, the FIFO queue of children waiting for one, and the pump that starts them. */
import { positionOf } from "./store/child-records.js";
import type { ChildRecord } from "./store/subagent-store.js";
import { type ChildCtx } from "./child-ctx.js";
import { start } from "./child-start.js";

/** The outcome of admit(): run now, or queue at `seq`. */
export interface Admission {
  run: boolean;
  seq?: number;
}

function serialize<T>(ctx: ChildCtx, fn: () => Promise<T>): Promise<T> {
  const run = ctx.gate.then(fn, fn);
  ctx.gate = run.catch(() => {});
  return run;
}

/** A slot-directory failure: reported once per distinct message (the queue retries every poll). */
export function slotError(ctx: ChildCtx, e: unknown): void {
  const msg = e instanceof Error ? e.message : String(e);
  if (msg === ctx.lastSlotError) return;
  ctx.lastSlotError = msg;
  ctx.port.onError(new Error(`subagent slots (${ctx.pool.dir}): ${msg}; sub-agents queue until it works`));
}

/**
 * Whether `id` runs now (and then holds its slot) or waits, never ahead of one already queued (FIFO). A decision to
 * queue reserves its place in the order at once, inside the serialized section. Never rejects.
 */
export function admit(ctx: ChildCtx, id: string, parentThreadId: string): Promise<Admission> {
  return serialize(ctx, async () => {
    try {
      if (ctx.reserved.size === 0 && !ctx.port.holdsStart?.(parentThreadId) && !queuedToStart(ctx).length && (await take(ctx, id))) return { run: true };
    } catch (e) {
      slotError(ctx, e);
    }
    const seq = ++ctx.queueSeq;
    ctx.reserved.set(id, seq);
    return { run: false, seq };
  });
}

const queuedToStart = (ctx: ChildCtx): ChildRecord[] => ctx.records.filter((r) => r.state === "queued" && !ctx.port.holdsStart?.(r.parentThreadId));

/** Take a wolf slot and a host slot, or neither. Never throws. */
async function take(ctx: ChildCtx, id: string): Promise<boolean> {
  const parked = [...ctx.held].filter((child) => ctx.port.parked?.(child)).length;
  if (ctx.closed || ctx.held.size - parked >= ctx.maxRunning) return false;
  if (!(await ctx.pool.tryAcquire(id, parked))) return false;
  if (ctx.closed) {
    ctx.pool.release(id); // wolfd closed while the slot was being taken
    return false;
  }
  ctx.held.add(id);
  return true;
}

/** Hold a slot regardless of the caps (a child that was already running at boot). */
export async function hold(ctx: ChildCtx, rec: ChildRecord): Promise<void> {
  if (!(await ctx.pool.claim(rec.id))) {
    ctx.held.add(rec.id); // (it is running: it counts against the wolf cap even without a host slot file)
    return;
  }
  if (ctx.closed) {
    ctx.pool.release(rec.id);
    return;
  }
  ctx.held.add(rec.id);
}

export function releaseSlot(ctx: ChildCtx, rec: ChildRecord): void {
  releaseSlotOf(ctx, rec.id);
}

function releaseSlotOf(ctx: ChildCtx, id: string): void {
  if (ctx.held.delete(id)) ctx.pool.release(id);
}

/** A waiting message and who typed it. */
interface PendingMessage {
  text: string;
  owner: boolean;
}

/** What a starting child is told: its brief (a child that never ran) and the messages that arrived while it queued. */
export function startInput(ctx: ChildCtx, rec: ChildRecord, resume: boolean): string {
  return [...(resume ? [] : [rec.brief]), ...(rec.pending ?? [])].join("\n\n");
}

/** The waiting messages, each with whether the owner typed it. */
export function pendingOf(rec: ChildRecord): PendingMessage[] {
  const list = rec.pending ?? [];
  const mark = rec.pendingOwner;
  const valid = Array.isArray(mark?.of) && Array.isArray(mark.at) && mark.of.length === list.length && mark.of.every((t, i) => t === list[i]);
  return list.map((text, i) => ({ text, owner: valid && mark!.at.includes(i) }));
}

export function setPending(rec: ChildRecord, messages: readonly PendingMessage[]): void {
  delete rec.pending;
  delete rec.pendingOwner;
  if (messages.length === 0) return;
  rec.pending = messages.map((m) => m.text);
  const at = messages.flatMap((m, i) => (m.owner ? [i] : []));
  if (at.length) rec.pendingOwner = { of: [...rec.pending], at };
}

/** Take off the record the messages a submit just delivered; whatever arrived meanwhile stays. */
export function delivered(rec: ChildRecord, sent: readonly PendingMessage[]): void {
  const left = pendingOf(rec);
  for (const m of sent) {
    const i = left.findIndex((x) => x.text === m.text && x.owner === m.owner);
    if (i >= 0) left.splice(i, 1);
  }
  setPending(rec, left);
}

/** Of waiting messages, the ones the owner typed. */
export const ownerTyped = (messages: readonly PendingMessage[]): string[] => messages.filter((m) => m.owner).map((m) => m.text);

/** Start queued children, oldest first, while slots are free; then refresh their positions. Never rejects. */
export function pump(ctx: ChildCtx): Promise<void> {
  return serialize(ctx, async () => {
    try {
      await pumpOnce(ctx);
    } catch (e) {
      ctx.port.onError(e);
    }
  });
}

async function pumpOnce(ctx: ChildCtx): Promise<void> {
  while (!ctx.closed) {
    const next = queuedToStart(ctx).sort((a, b) => (a.queuedSeq ?? 0) - (b.queuedSeq ?? 0))[0];
    if (!next) break;
    // A spawn that decided to queue ahead of it has not put its record in yet: it goes first.
    if ([...ctx.reserved.values()].some((q) => q < (next.queuedSeq ?? 0))) break;
    if (!(await take(ctx, next.id))) break;
    if (next.state !== "queued") {
      // Stopped (or otherwise settled) while its slot was being taken.
      releaseSlotOf(ctx, next.id);
      continue;
    }
    await start(ctx, next);
  }
  if (ctx.closed) return;
  const queued = ctx.records.filter((r) => r.state === "queued");
  for (const id of [...ctx.shownPosition.keys()]) if (!queued.some((r) => r.id === id)) ctx.shownPosition.delete(id);
  for (const r of queued) {
    const pos = positionOf(ctx.records, r);
    if (ctx.shownPosition.get(r.id) !== pos) {
      ctx.shownPosition.set(r.id, pos);
      ctx.announce(r);
    }
  }
  // Another wolfd may free a host slot without telling us: poll while anything waits.
  if (queued.length > 0 && !ctx.pollTimer) {
    ctx.pollTimer = setInterval(() => void pump(ctx), ctx.opts.slotPollMs ?? 2000);
    ctx.pollTimer.unref();
  } else if (queued.length === 0 && ctx.pollTimer) {
    clearInterval(ctx.pollTimer);
    ctx.pollTimer = undefined;
  }
}

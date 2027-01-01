/** Builds the ChildCtx (the old constructor body) and holds the two ctx functions, persist and announce. */
import { join } from "node:path";
import { Outbox, RetryTimers } from "./store/child-outbox.js";
import { Installs } from "./isolation/child-installs.js";
import { DEFAULT_HOST_MAX, SlotPool } from "./subagent-slots.js";
import type { ChildRecord } from "./store/subagent-store.js";
import type { SubagentOptions, SubagentPort } from "./child-types.js";
import { workspace } from "../adapters/workspace.js";
import { hub as hubPort } from "../adapters/hub.js";
import type { ChildCtx } from "./child-ctx.js";
import { dormantSummary, summaryOf } from "./child-summary.js";
import { slotError } from "./child-slots.js";
const { WriterGuard } = workspace();
const { runDir } = hubPort();

/** The manager's own persist, send and discard, which the ctx calls through (see ChildCtx). */
export interface Through {
  persist: ChildCtx["persist"];
  send: ChildCtx["send"];
  discard: ChildCtx["discard"];
}

export function createCtx(port: SubagentPort, opts: SubagentOptions, through: Through): ChildCtx {
  const { childSet: set, summaryEnv: env } = port;
  let queueSeq = 0;
  for (const r of set.records) queueSeq = Math.max(queueSeq, r.queuedSeq ?? 0);
  const ctx: ChildCtx = {
    set,
    env,
    get records() {
      return set.records;
    },
    set records(v) {
      set.records = v;
    },
    port,
    opts,
    log: port.ledger,
    closed: false,
    persist: () => through.persist(),
    send: (...a) => through.send(...a),
    discard: (rec) => through.discard(rec),
    announce: (rec) => announce(ctx, rec),
    pool: new SlotPool(opts.slotDir ?? join(runDir(), "subagent-slots"), Math.max(1, Math.floor(opts.hostMax ?? DEFAULT_HOST_MAX)), port.name, (e) =>
      slotError(ctx, e),
    ),
    maxRunning: Math.max(1, Math.floor(opts.maxRunning ?? 3)),
    held: new Set(),
    queueSeq,
    gate: Promise.resolve(),
    pollTimer: undefined,
    shownPosition: new Map(),
    reserved: new Map(),
    lastSlotError: "",
    outbox: new Outbox(set.records),
    retries: new RetryTimers(),
    parentWatch: new Map(),
    chains: new Map(),
    guard: new WriterGuard(),
    featureLocks: new Map(),
    unobserve: new Map(),
    opening: new Map(),
    installs: new Installs(),
    starting: new Map(),
    lastError: new Map(),
    idleRetried: new Map(),
    turnChain: new Map(),
    releasing: new Map(),
    resultDelivered: new Set(),
    releaseWaiting: new Set(),
    shipWatch: new Map(),
    featureWait: new Map(),
    merging: new Set(),
    worktreeOps: new Map(),
    resumeIntent: new Map(),
  };
  return ctx;
}

/** The thread's summary changed: update it and tell the clients. */
function announce(ctx: ChildCtx, rec: ChildRecord): void {
  if (ctx.set.dormant.has(rec.id)) return ctx.port.emitWolf({ type: "thread-updated", thread: dormantSummary(ctx.env, rec) });
  const thread = ctx.port.thread(rec.id);
  if (!thread) return;
  thread.summary = summaryOf(ctx.env, rec);
  ctx.port.emitWolf({ type: "thread-updated", thread: thread.threadSummary() });
}

export function persist(ctx: ChildCtx): void {
  ctx.set.persist();
}

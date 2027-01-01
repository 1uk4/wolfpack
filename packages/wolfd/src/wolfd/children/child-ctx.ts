/**
 * ChildCtx: the one context object the child modules share (the state the old SubagentManager held as private fields).
 * Each map, set and counter has exactly one owner module: the owner creates, sets and clears its entries; other modules
 * only read it, or call the owner's functions. `records`, `port`, `opts`, `log` and `closed` are the shared base.
 */
import type { ChildLedger } from "./store/child-ledger.js";
import type { Outbox, RetryTimers } from "./store/child-outbox.js";
import type { Installs } from "./isolation/child-installs.js";
import type { SlotPool } from "./subagent-slots.js";
import type { SilenceCause } from "./child-text.js";
import type { ChildRecord } from "./store/subagent-store.js";
import type { ChildSet } from "./child-state.js";
import type { SummaryEnv } from "./child-summary.js";
import type { SubagentOptions, SubagentPort, ToolOutcome } from "./child-types.js";
import type { ThreadRuntime } from "../threads/thread.js";
import type { send } from "./child-start.js";
import type { discard } from "./child-spawn.js";
import type { workspace } from "../adapters/workspace.js";

export const fail = (text: string): ToolOutcome => ({ text, isError: true });

export interface ChildCtx {
  /** The registry-owned child set (the one instance) and what its summaries read. */
  readonly set: ChildSet;
  readonly env: SummaryEnv;
  /** The set's records (a view of `set.records`). */
  records: ChildRecord[];
  readonly port: SubagentPort;
  readonly opts: SubagentOptions;
  /** The child ledgers (the port's). */
  readonly log: ChildLedger;
  /** Set by close(); every timer and async tail checks it. */
  closed: boolean;
  /** Write the records to the registry. */
  persist(): void;
  /**
   * Through the manager instance, so what wraps or replaces the manager's own persist, send or discard (the integration
   * tests do) sees every call, the internal ones included.
   */
  send(...a: Parameters<typeof send> extends [unknown, ...infer R] ? R : never): ReturnType<typeof send>;
  discard(rec: ChildRecord): ReturnType<typeof discard>;
  /** The thread's summary changed: update it and tell the clients. */
  announce(rec: ChildRecord): void;

  // child-slots owns:
  readonly pool: SlotPool;
  readonly maxRunning: number;
  readonly held: Set<string>;
  queueSeq: number;
  gate: Promise<unknown>;
  pollTimer: ReturnType<typeof setInterval> | undefined;
  readonly shownPosition: Map<string, number>;
  /** Spawns/resumes that decided to queue and have not yet put their record in: id -> queue seq (keeps FIFO tight). */
  readonly reserved: Map<string, number>;
  lastSlotError: string;

  // child-delivery owns:
  readonly outbox: Outbox;
  readonly retries: RetryTimers;
  readonly parentWatch: Map<string, () => void>;
  readonly chains: Map<string, Promise<void>>;

  // child-isolation owns:
  /** The running writers, by git working dir (children; the threads themselves are checked live). */
  readonly guard: InstanceType<ReturnType<typeof workspace>["WriterGuard"]>;
  readonly featureLocks: Map<string, Promise<unknown>>;

  // child-start owns:
  readonly unobserve: Map<string, () => void>;
  /** Dormant children being attached, by child id: concurrent uses share one attach. */
  readonly opening: Map<string, Promise<void>>;
  /** Dependency installs in flight for children that have not been given their brief yet, by child id. */
  readonly installs: Installs;
  /**
   * Children being given their brief: from spawn or start() through the install to the moment the brief submit has
   * landed (or failed). A message in that span waits in `rec.pending` (it is neither a resume nor a steer). The value
   * is a token, so a stale finisher (a stopped start whose install was killed) cannot clear a newer one.
   */
  readonly starting: Map<string, symbol>;

  // child-turns owns:
  readonly lastError: Map<string, string>;
  /** Children resumed once after a silent-turn abort, with the cause of that first abort. */
  readonly idleRetried: Map<string, SilenceCause>;
  readonly turnChain: Map<string, Promise<void>>;
  /** Owner releases in flight, per child: a resume waits for its child's. */
  readonly releasing: Map<string, Promise<void>>;
  readonly resultDelivered: Set<string>;
  readonly releaseWaiting: Set<string>;

  // child-merge owns:
  readonly shipWatch: Map<string, () => void>;
  /** Feature-complete turns waiting for the ship's merge: featureId -> the thread and the child ids whose branch is not merged yet. */
  readonly featureWait: Map<string, { thread: ThreadRuntime; recs: Set<string> }>;
  readonly merging: Set<string>;
  /** Per child: the tail of its worktree operations (settle cleanup, resume recreate), run one after the other. */
  readonly worktreeOps: Map<string, Promise<void>>;
  /** Per child: resumes in flight. A cleanup that finds one yields, so a resume never loses its worktree. */
  readonly resumeIntent: Map<string, number>;
}

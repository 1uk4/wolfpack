/** What a thread needs from the wolf-wide server around it. */
import type { FocusStore } from "../ports/focus-store.js";
import type { AttachmentRef, SubmitAck, ThreadTier, WolfEvent } from "@wolfpack/protocol";
import type { EngineConversation } from "@wolfpack/engine/turn";
import type { PendingNotice } from "./task-notice.js";
import type { ThreadChild } from "./thread-child.js";
import type { ThreadRuntime } from "./thread.js";
import { HttpError } from "../http-error.js";

export type WolfEventDraft = WolfEvent extends infer E ? (E extends unknown ? Omit<E, "id" | "wolf" | "at"> : never) : never;

/** What a thread needs from the wolf-wide server around it. */
export interface ThreadHost {
  readonly name: string;
  readonly den: string | undefined;
  readonly focus: FocusStore;
  readonly settleMs: number;
  closing(): boolean;
  emitWolf(draft: WolfEventDraft): void;
  /** Observer for the live pack map: a tool started in a thread. Must not throw or block. */
  toolStarted?(threadId: string, toolName: string, args: unknown): void;
  /** Observer for the live pack map: a top-level tool finished (args from its start, result text). Must not throw or block. */
  toolEnded?(threadId: string, toolName: string, args: unknown, resultText: string, isError: boolean): void;
  /** Runs before a home or feature thread starts a turn (any submit path): wolfd refreshes the workspace instructions. Must not throw. */
  beforeTurn?(threadId: string): void | Promise<void>;
  onError(error: unknown): void;
  /** The named refusal when chat is switched off for the provider of this model tier (Settings → Connections), else undefined. Read per turn. */
  chatBlock?(tier: ThreadTier): string | undefined;
  /** Switch a conversation to a model tier (engine configure). Unset: tiers are not switchable on this wolf. */
  applyTier?(conv: EngineConversation, tier: ThreadTier): Promise<void>;
  /** The task-update notice due for a conversation (bound item changed since the last one). Unset: no notices. */
  taskNotice?(conversationId: string, deadlineMs?: number): Promise<PendingNotice>;
  /** How long a submit waits for the notice before sending without it. Default 1500. */
  taskNoticeDeadlineMs?: number;
  /**
   * Stall watchdog: a running turn with no engine event for this long (ms) while no tool is executing is reported
   * (an `error` thread event) and aborted. Default 120000; 0 disables.
   */
  stallTimeoutMs?: number;
  /** The threads above this one (its parent first), by `parentThreadId`. Unset: none. */
  ancestorsOf?(id: string): ThreadRuntime[];
  /** Every thread below this one (children, then theirs). Unset: none. */
  descendantsOf?(id: string): ThreadRuntime[];
  /** A subagent's view of its own stored state, summary, ledger and token use. Unset: the thread's own summary stands. */
  child?: ThreadChild;
  /** A subagent's owner-origin submit and abort, run by the manager (ledger, queue, resume, hold). Unset: the thread runs them itself. */
  /** The owner stopped this thread's turn / it got another one: its sub-agents' waiting results are held, then released. */
  holdDeliveries?(id: string): void;
  releaseDeliveries?(id: string): void;
  childOwner?: {
    submit(id: string, text: string, whenBusy: "steer" | "followUp" | "reject", refs: readonly AttachmentRef[]): Promise<SubmitAck>;
    abort(id: string): Promise<void>;
    /** False once the child is stopped or settled: an abort's re-send must not start it again. */
    canResend(id: string): Promise<boolean>;
    /** Keep the owner's unread messages for the child's next resume; `kept` false when there is none to come. */
    keep(id: string, texts: readonly string[]): Promise<{ state: string; kept: boolean }>;
  };
}

/** Refuses a turn when chat is switched off for the tier's provider: tells the thread (emit), then throws use_off. */
export function assertChatOn(host: Pick<ThreadHost, "chatBlock">, tier: ThreadTier, emit: (message: string) => void): void {
  const off = host.chatBlock?.(tier);
  if (!off) return;
  emit(off);
  throw new HttpError("use_off", off);
}

/** What the sub-agent manager is configured with, and what it needs from the server around it. */

import type { ChildLedger } from "./store/child-ledger.js";
import type { ChildSet } from "./child-state.js";
import type { SummaryEnv } from "./child-summary.js";
import type { FocusStore } from "../ports/focus-store.js";
import type { AnyThreadSummary } from "@wolfpack/protocol";
import type { ConfigureOptions, EngineConversation } from "@wolfpack/engine/turn";
import type { ThreadRuntime, WolfEventDraft } from "../threads/thread.js";

export interface SubagentOptions {
  /** The wolf's directory (where wolf.yaml lives): `<wolfHome>/agent/agents` is the wolf's roster layer. */
  wolfHome: string;
  /** The home thread's cwd: the default cwd of a spawn, and where `<cwd>/.pi/agents` is looked up. */
  workspace: string;
  /** The home system prompt for a cwd (its "Your workspace is …" line): a feature thread that moves gets it from the next turn. */
  instructionsFor?(cwd: string): Promise<string>;
  /** The workspace's hub standards (lower-case name to text), read at each child start. */
  hubStandards?(): Readonly<Record<string, string>>;
  workspaceRules?(cwd: string): Promise<string | undefined>;
  /** Refreshes the hub standards before a spawn (bounded by the caller), so a child gets the current snapshot. Never fails a spawn. */
  beforeSpawn?(): Promise<void>;
  /** Where worktrees go (wolf.yaml `workspaces.root`). Default `<wolfHome>/workspaces`. */
  workspacesRoot?: string;
  /** wolf.yaml `workspaces.autosquash`: fold a task branch's fixup! commits at merge. Default false. */
  autosquash?: boolean;
  /** workspace.yaml adapter.config.merge: how a task branch lands on its feature branch. Default rebase-ff. */
  mergeStyle?: "rebase-ff" | "merge-commit";
  /** Adapter capabilities of the wolf's workspace (workspace.yaml). `isolate: false` (folder adapter): no worktrees, children run in place. Unset: git. */
  capabilities?: { isolate?: boolean; status?: boolean; history?: boolean; review?: boolean };
  /** workspace.yaml `standards.needs`: capabilities a standard requires. */
  standardNeeds?: Record<string, readonly string[]>;
  /** An existing conversation as it is stored (no reconciling with the home configuration: a child keeps its own). */
  getConversation(id: string): Promise<EngineConversation | undefined>;
  /** Terminate a child's owner task (the parked task its conversation hangs under). */
  releaseOwner(taskId: string): Promise<void>;
  /** Free what the model provider holds for a settled child's conversation (a plug-in's parked process). A resume starts cold. */
  releaseModel?(conversationId: string): Promise<void>;
  /** A child conversation was created for `item` (the parent's work item at spawn): usage stamping pins its rows to it. Must not throw. */
  onChildStarted?(conversationId: string, item: string | undefined, cwd: string): void;
  /** A conversation owned by a parked task of `ownerId`. */
  createOwned(ownerId: string, init: ConfigureOptions): Promise<{ conversation: EngineConversation; taskId: string }>;
  /** A tier resolved through the wolf's model table. Throws for a tier it cannot resolve. */
  resolveTier(tier: string): { provider: string; modelId: string; thinking?: string };
  /** Names of every tool the engine can offer a conversation. */
  registeredTools(): string[];
  /** Per-wolf cap on running children (wolf.yaml `subagents.maxRunning`). Default 3. */
  maxRunning?: number;
  /** Per-host cap across every wolfd on the host. Default 6. */
  hostMax?: number;
  /** The host-wide slot directory. Default `~/.wolfpack/run/subagent-slots`. */
  slotDir?: string;
  /** How often (ms) a queued child retries a host slot another wolfd may have freed. Default 2000. */
  slotPollMs?: number;
  /** A work item's stage from the Work API (undefined when unknown): lets a merge catch up with a ship it missed. */
  workStage?(workId: string): Promise<string | undefined>;
  /** First delay (ms) before a failed delivery to a parent is tried again; doubles up to 30s. Default 500. */
  retryBaseMs?: number;
}

/** What the manager needs from the server around it. */
export interface SubagentPort {
  readonly name: string;
  holdsStart?(parentThreadId: string): boolean;
  parked?(childThreadId: string): boolean;
  readonly den: string;
  /** Where the child records are kept. */
  readonly childSet: ChildSet;
  /** What a child's summary reads: the wolf name, the set and the parent's closed flag. */
  readonly summaryEnv: SummaryEnv;
  readonly focus: FocusStore;
  /** The one shared per-child ledger store (owned by the thread registry). */
  readonly ledger: ChildLedger;
  thread(id: string): ThreadRuntime | undefined;
  /** Is this a thread wolfd knows (attached, or registered on disk)? */
  knownThread(id: string): boolean;
  threadOfConversation(conversationId: string): ThreadRuntime | undefined;
  /** Register a thread for an existing or new child conversation and attach it. */
  attachChild(summary: AnyThreadSummary, conv: EngineConversation): Promise<ThreadRuntime>;
  /** Unregister (and close) a child's thread. */
  detachChild(id: string): Promise<void>;
  emitWolf(draft: WolfEventDraft): void;
  onError(error: unknown): void;
  /** task_done in `thread` shipped the last open task of `featureId` (end-of-feature flow; the port decides whether this thread owns it). */
  featureComplete?(thread: ThreadRuntime, featureId: string): Promise<void> | void;
  settleMs: number;
}

/** What a tool call answers the model. */
export interface ToolOutcome {
  text: string;
  isError?: boolean;
}

export interface SpawnParams {
  agent: string;
  task: string;
  name?: string;
  model?: string;
  cwd?: string;
  isolation?: string;
}

/**
 * What a WolfServer is built from: the options wolfd passes it and how feature threads get their conversations.
 */
import type { PriceTable } from "../ports/usage.js";
import { type ThreadTier } from "@wolfpack/protocol";
import { type EngineConversation, type WolfEngine } from "@wolfpack/engine/turn";
import type { KbRoots } from "@wolfpack/kb-store/shared";
import type { HubTarget as HubEventsTarget } from "../ports/hub.js";
import type { MemoryReadConfig } from "../ports/memory.js";
import { type ClassifierModelRequest } from "../focus/classifier.js";
import type { AskBridge } from "../../extensions/ask.js";
import { type ModelTable } from "@wolfpack/engine";
import type { PromptBlock, ToolInfo } from "@wolfpack/prompts";
import type { ActivityPublisher } from "../activity/activity-publisher.js";
import { workspace } from "../adapters/workspace.js";
import type { ThreadCostSource } from "../threads/thread-cost.js";
import type { ThreadHost } from "../threads/thread-tools.js";
import type { MessageSender } from "../wolf-messages/message-tool.js";
import type { Children } from "../children/children.js";
import type { SubagentOptions } from "../children/child-types.js";
import type { ThreadReviewBridge } from "../threads/thread-review-tool.js";

export interface WolfServerOptions {
  /** Wolf name: used as the protocol wolf id/name and in the thread id `<name>/home`. */
  name: string;
  /** Runs before a home or feature thread starts any turn (owner submit, wakeup, handoff): wolfd refreshes the workspace instructions and reconfigures when their revision changed. Never fails the turn. */
  beforeSubmit?: (threadId: string) => void | Promise<void>;
  /** The hub said a workspace instructions doc or standard changed (event `workspace.instructions-changed`). */
  onInstructionsChanged?: (ev: { workspace: string; name: string; revision: number; deleted: boolean }) => void;
  /** The hub said a pack-wide skill changed. */
  onPackSkillsChanged?: () => void;
  onHubResync?: () => void;
  onHubAlive?: (alive: boolean) => void;
  /** @internal test seam: runs just before a handoff records the opener on a thread; a throw fails that save (and only that save). */
  beforeOpenerSave?: (threadId: string) => void | Promise<void>;
  /** Drops the model provider's session of a conversation; rejects when it could not. */
  releaseSession?: (conversation: import("@wolfpack/engine/turn").EngineConversation) => Promise<void>;
  host?: string;
  drain?: import("@wolfpack/engine/turn").DrainGate;
  /** The home conversation. */
  conversation: EngineConversation;
  /** Creates and reopens the conversations behind feature threads. Unset: this wolf refuses to host feature threads. */
  conversations?: ThreadConversations;
  /** Subagents: where their roster lives and how their conversations are created. Unset: this wolf has no spawn tools' manager. */
  subagents?: SubagentOptions & { bridge?: { manager?: Children; recordUsage?: (conversationId: string, tokens: number) => void } };
  /** The home thread's handoff tools (thread_open, threads_list): the server fills in their host. Unset: the tools refuse. */
  threadBridge?: {
    host?: ThreadHost;
    messages?: MessageSender;
    handoffs?: import("../cards/handoff-rows.js").HandoffRows;
    refusal?: import("../threads/thread-tools.js").ThreadBridge["refusal"];
  };
  /** The ask tools' view of thread state (ask_revise validation, hold-your-turn). Unset: the ask tools find none. */
  askBridge?: AskBridge;
  /** thread_review's view of the feature threads (status, branch, last reply, open asks). Unset: the tool finds no threads. */
  threadReviewBridge?: ThreadReviewBridge;
  /** How long submit/abort wait for the event pump to observe the effect. Default 5000. */
  settleTimeoutMs?: number;
  /** Stall watchdog: abort a running turn silent for this many ms (no model events, no tool running). Default 120000; 0 disables. */
  stallTimeoutMs?: number;
  /** The wolf's den: its MemoryEvent bus feeds `GET /v1/wolves/:name/events`. Omitted: that stream stays empty. */
  den?: string;
  /** Whether the memory extension is installed on this wolf; picks the `memory_unavailable` message. Unset: generic. */
  memoryExtension?: boolean;
  /**
   * KB roots resolved at startup (sandbox-aware: KB_BASE / KB_OPS from the effective env, den-local state under the
   * den). Unset when the wolf has none. The KB routes (graph, entries, pipeline) read from here.
   */
  kbRoots?: KbRoots;
  /** This wolf is the librarian (wolf.yaml `memory.librarian`): reported as `librarian` on its summary. */
  librarian?: boolean;
  /** Memory settings for the read-only memory status route. Unset: sandbox off, default thresholds. */
  memoryConfig?: MemoryReadConfig;
  /** The wolf's resolved model table: prices the memory plan with the model consolidation really uses. Unset: loaded from env. */
  modelTable?: ModelTable;
  /** The Work API client settings (effective WORK_ENDPOINT / WORK_TOKEN) behind the work Record route. */
  work?: { endpoint?: string; token?: string; perWolf?: boolean };
  /** The hub's event stream: an approved graduation request closes the feature thread live. Unset: closing waits for closedReasonOf. */
  hubEvents?: HubEventsTarget;
  /** Live pack map: publishes activity events to the hub (fire and forget). Unset: nothing is published. */
  activity?: ActivityPublisher;
  // ---- header git tree ----
  /** The wolf.yaml this wolfd runs from: the /settings routes read and edit it. Unset: they answer 404. */
  configFile?: string;
  /** The environment the wolf runs with, for the /settings env-name report and workspace rebuild keys. Unset: no keys resolve for rebuilds (process.env is never used). */
  env?: NodeJS.ProcessEnv;
  /** Workspace rebuild settings (wolf.yaml `worktree:`). `validateOrigin` is a construction-time test seam, never read from a request. */
  workspaceOps?: { workspacesRoot?: string; storeDir?: string; pnpmPath?: string; validateOrigin?: (origin: string) => boolean };
  /** Restart this wolfd (exit so the supervisor starts it again). Unset = nothing supervises it: /settings/restart answers 409. */
  restart?: () => void;
  applyCompactionStartAt?: (startAt: number | undefined) => void;
  /** A restart is refused until the process has been up this long (default 60000): systemd's start limit is 5 per 300s. */
  restartMinUptimeMs?: number;
  /** Process uptime in ms. Default process.uptime(); a test seam. */
  uptimeMs?: () => number;
  /** The wolf's home dir: where `agent/prompts/<id>.md` overrides live. Unset: /prompts answers 404. */
  wolfHome?: string;
  /** wolf.yaml `identity:` (absolute) when set: the file the running wolf reads its identity from instead of `<wolf-home>/agent/AGENTS.md`. */
  identityFile?: string;
  /** The system-prompt blocks wolfd built at start-up (read-only in /prompts). */
  promptBlocks?: readonly PromptBlock[];
  /** The tools wolfd registered, with their descriptions (read-only in /prompts). */
  toolInfos?: readonly ToolInfo[];
  /** The wolf's workspace (the home thread's cwd): its git state is the home thread's `workspace`. Unset: home reports none. */
  workspace?: string;
  /** The hub id of this wolf's workspace (workspace.yaml name, folder id or directory name); the branch tree is served for this id only. */
  workspaceId?: string;
  /** The work domains this wolf serves; branch work ids use the domain only when there is exactly one. */
  domains?: string[];
  /** How long git answers behind `workspace` stay cached. Default 5000. */
  gitCacheMs?: number;
  /** Adapter capabilities of the wolf's workspace. `status: false` (folder adapter): no thread reports git state. Unset: git. */
  capabilities?: { isolate?: boolean; status?: boolean; history?: boolean };
  // ---- /header git tree ----
  /** The model each tier resolves to on this wolf (a hint shown beside the tier picker). */
  tierModels?: Partial<Record<ThreadTier, string>>;
  /** The pi provider each tier resolved to (the settings view carries it so the console knows what the wolf runs on). */
  tierProviders?: Partial<Record<ThreadTier, string>>;
  /** @internal test seam: the fetch the local key routes check keys with (default: the real one). */
  keysFetch?: import("@wolfpack/client/runtime").FetchLike;
  /** The resolved KB domains root; /healthz `kb` reports it with its current domain count. */
  kbRoot?: string;
  /** Called with faults the pump cannot surface over HTTP. */
  onError?: (error: unknown) => void;
  /** One fast-model completion for the focus classifier (classifier.ts). Unset: the classifier raises no cards. */
  classifierModel?: (req: ClassifierModelRequest) => Promise<string>;
  /** One MAIN-tier completion that drafts a loop (loops/loop-draft.ts). Unset: POST /v1/wolves/:name/loops/draft answers engine_error. */
  loopDraft?: (req: {
    domain: string;
    description: string;
    current?: Record<string, unknown>;
    timezone?: string;
  }) => Promise<import("@wolfpack/protocol").LoopDraftResponse>;
  /** Called after every finished turn on any thread (wolfd uses it to feed the usage ledger). Must not throw. */
  onTurnEnd?: (conversationId: string) => void;
  /** Per-thread usage totals for the cost route (thread-cost.ts). Unset: every thread reads as zero usage. */
  threadCosts?: ThreadCostSource;
  usageLedger?: { dir: string; priceOverride?: PriceTable; refresh?: () => Promise<void> };
}

/** How feature threads get their engine conversations (new ones, and the persisted ones again after a restart). */
export interface ThreadConversations {
  create(kind?: "loop"): Promise<EngineConversation>;
  get(id: string): Promise<EngineConversation | undefined>;
  halt?: WolfEngine["conversations"]["halt"];
  /** Switch a conversation to a model tier (configure with the tier's resolved model). Unset: no tier switching. */
  setTier?(conv: EngineConversation, tier: ThreadTier, stored?: { provider: string; id: string } | null): Promise<void>;
}

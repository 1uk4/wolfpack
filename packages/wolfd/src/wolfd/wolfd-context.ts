/**
 * What route modules see of the daemon: the ports (taken from the accessors once, in the WolfdServer constructor) plus the wolf
 * state the migrated handlers need. It grows per migrated route family; handlers never import `server.ts`.
 */
import type { EngineConversation } from "@wolfpack/engine/turn";
import type { HandoffRows } from "./cards/handoff-rows.js";
import type { WolfInbox } from "./wolf-messages/wolf-inbox.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import type {
  AnyThreadSummary,
  CardAnswers,
  SubmitAck,
  ThreadSettings,
  ThreadSettingsResponse,
  ThreadTier,
  ThreadWorkspace,
  WolfSummary,
} from "@wolfpack/protocol";
import type { ErrorCode } from "@wolfpack/protocol";
import type { KbRoots } from "@wolfpack/kb-store/shared";
import type { graduationActionsFor } from "../memory/actions.js";
import type { GraduationJobs } from "./graduation/graduation-jobs.js";
import type { HubTarget as HubEventsTarget } from "./ports/hub.js";
import type { HubPort } from "./ports/hub.js";
import type { KbPort } from "./ports/kb.js";
import type { MemoryPlanInput } from "./memory/memory-plan.js";
import type { MemoryActions } from "../memory/actions.js";
import type { MemoryEventBus } from "../memory/events.js";
import type { FocusStore } from "./ports/focus-store.js";
import type { MemoryPort } from "./ports/memory.js";
import type { PriceTable, UsagePort } from "./ports/usage.js";
import type { GitInfo, WorkspacePort } from "./ports/workspace.js";
import type { Children } from "./children/children.js";
import type { ThreadCostSource } from "./threads/thread-cost.js";
import type { PromptBlock, ToolInfo } from "@wolfpack/prompts";
import type { ThreadRuntime, WolfEventDraft } from "./threads/thread.js";
import type { WorkspaceApiDeps } from "./workspace/workspace-api.js";
import type { WsContext } from "./workspace/workspace-contexts.js";
import type { WorkspaceEvents } from "./workspace/workspace-events.js";
import type { WorkspaceOps } from "./workspace/workspace-ops.js";
import type { LoopDraftResponse, WolfLoopRunResponse, LastConsolidate, LastPromote } from "@wolfpack/protocol";
import type { WolfSettingsStore } from "./lifecycle/wolf-settings.js";

/** The slice of WolfServerOptions the migrated handlers read (WolfServerOptions satisfies it). */
interface WolfdRouteOptions {
  configFile?: string;
  env?: NodeJS.ProcessEnv;
  wolfHome?: string;
  workspace?: string;
  identityFile?: string;
  promptBlocks?: readonly PromptBlock[];
  toolInfos?: readonly ToolInfo[];
  restart?: () => void;
  applyCompactionStartAt?: (startAt: number | undefined) => void;
  restartMinUptimeMs?: number;
  uptimeMs?: () => number;
  tierModels?: Partial<Record<ThreadTier, string>>;
  tierProviders?: Partial<Record<ThreadTier, string>>;
  den?: string;
  /** Drops the model provider's session of a conversation; rejects when it could not. */
  releaseSession?: (conversation: EngineConversation) => Promise<void>;
  onError?: (error: unknown) => void;
  threadCosts?: ThreadCostSource;
  usageLedger?: { dir: string; priceOverride?: PriceTable; refresh?: () => Promise<void> };
  conversations?: { setTier?: unknown };
  capabilities?: { isolate?: boolean; status?: boolean };
  workspaceId?: string;
  domains?: string[];
  hubEvents?: HubEventsTarget;
  work?: { endpoint?: string; token?: string; perWolf?: boolean };
}

/** The live thread registry and the thread operations the thread routes call (closures over private WolfdServer state). */
interface ThreadOps {
  /** Every thread's summary, dormant sub-agents included. */
  summaries(): AnyThreadSummary[];
  home(): ThreadRuntime;
  subagents(): Children | undefined;
  gitInfo(): GitInfo;
  withWorkspace<S extends AnyThreadSummary>(summary: S): Promise<S>;
  workspaceOf(t: Pick<ThreadRuntime, "summary">): Promise<ThreadWorkspace | undefined>;
  openFeature(workItemId: string): Promise<{ summary: AnyThreadSummary; created: boolean }>;
  /** Start one loop run in its own thread (work-wolfpack-uQZeXFE). */
  /** Load a thread that is not loaded yet (a saved loop run, a settled sub-agent) before a route looks it up. */
  open(id: string): Promise<void>;
  startLoop(a: { workId: string; runId: string; whenBusy: "parallel" | "wait" }): Promise<WolfLoopRunResponse>;
  /** Draft a loop from a description; nothing is saved (work-wolfpack-z13FpiK). */
  draftLoop(a: { domain: string; description: string; current?: Record<string, unknown>; timezone?: string }): Promise<LoopDraftResponse>;
  handoff(
    open: { summary: AnyThreadSummary; created: boolean },
    h: { firstPrompt?: string | undefined; openerThreadId?: string | undefined },
  ): Promise<AnyThreadSummary>;
  /** Marks the home thread created; true when this call created it (201). */
  claimHomeCreated(): boolean;
  settingsResponse(t: ThreadRuntime): ThreadSettingsResponse;
  checkFeature(id: string): ThreadRuntime;
  closedReasonOf(workItemId: string, threadId: string): Promise<string | undefined>;
  markClosed(t: ThreadRuntime, reason: string): string[];
  closeByOwner(t: ThreadRuntime): void;
  persistSettings(t: ThreadRuntime, s: ThreadSettings): void;
  mirrorAutoShip(t: ThreadRuntime): void;
  forgetCloseCheck(threadId: string): void;
  emitWolf(draft: WolfEventDraft): void;
  /** Stop the thread's sub-agents and drop it from the live registry. */
  detach(t: ThreadRuntime): void;
  effectiveModelView(t: ThreadRuntime, stored: { provider: string; id: string } | null): { effective?: { provider: string; id: string }; fallback?: boolean };
  assertPickableModel(m: { provider: string; id: string }): Promise<void>;
  focusView(t: ThreadRuntime): { workspace: string | null; itemId: string | null };
  moveFocus(t: ThreadRuntime, body: { workspace?: string; itemId?: string }): Promise<void>;
  clearFocus(t: ThreadRuntime): void;
}

/** The memory routes' view of wolfd state: the extension's actions, the read inputs, and the manual-consolidation flags (closures over WolfdServer fields). */
interface MemoryOps {
  /** The extension's actions; throws `memory_unavailable` when memory is inert or not loaded. */
  actions(): MemoryActions;
  /** The actions, or undefined when there is none. */
  actionsFor(): MemoryActions | undefined;
  readInput(): Parameters<MemoryPort["memoryState"]>[0];
  planContext(): Omit<MemoryPlanInput, "doc" | "den" | "query" | "now">;
  lastPromote(): LastPromote | null;
  consolidating(): { jobId: string } | null;
  setConsolidating(v: { jobId: string } | null): void;
  lastConsolidate(): LastConsolidate | null;
  setLastConsolidate(v: LastConsolidate | null): void;
  emit(ev: Parameters<MemoryEventBus["emit"]>[0]): void;
}

/** The graduation routes' view of wolfd state: the jobs, the extension's actions, and the thread-busy and promote closures. */
interface GraduationOps {
  jobs: GraduationJobs;
  /** The extension's graduation actions, or undefined when the tasks extension is not loaded. */
  actions(): ReturnType<typeof graduationActionsFor> | undefined;
  failure(e: unknown): { code: ErrorCode; message: string };
  threadRunningReason(workItemId: string): string | undefined;
  onGraduationCommand(itemId: string): Promise<"started" | "already">;
}

export interface WolfdContext {
  name: string;
  opts: WolfdRouteOptions;
  hub: HubPort;
  workspace: WorkspacePort;
  usage: UsagePort;
  kb: KbPort;
  memory: MemoryPort;
  focusStore: FocusStore;
  /** Closures over private WolfdServer state (the settings store is shared with the color field and the memory settings routes). */
  settingsStore(): WolfSettingsStore | undefined;
  drain?: import("./lifecycle/wolf-drain.js").WolfDrain;
  subagentCaps(): { perWolf: number; perHost: number } | undefined;
  wolfSummary(): WolfSummary;
  runningThreads(): { title?: string; subagent?: true }[];
  /** Pending cards across every thread of this wolf. */
  pendingCards(): unknown[];
  checkThread(id: string): ThreadRuntime;
  assertOpen(t: ThreadRuntime): Promise<void>;
  checkWolf(name: string): void;
  /** The per-process boot id the thread stream stamps on its frames. */
  boot: string;
  parallelFolderNotice(t: ThreadRuntime): Promise<string>;
  /** Tell the focus classifier an owner message was accepted (no-op without a classifier). */
  classifierOwnerMessage(threadId: string, input: string): void;
  /** The wolf-level SSE streams; they write to `res` themselves. */
  streams: { activity(req: IncomingMessage, res: ServerResponse, url: URL): void; memory(req: IncomingMessage, res: ServerResponse): void };
  threads: ThreadOps;
  /** Wolf messages from the hub (work-wolfpack-5lTvLWP). */
  wolfInbox: WolfInbox;
  memoryOps: MemoryOps;
  graduation: GraduationOps;
  /** The KB roots; throws `kb_unavailable` when this wolf has none. */
  kbRoots(): KbRoots;
  /** The Workspace API deps, ops, events stream and context lookups (lazy closures over WolfdServer state). */
  ws: {
    api(): WorkspaceApiDeps;
    ops(): WorkspaceOps;
    events(): WorkspaceEvents;
    contexts(): Map<string, WsContext>;
    defaultContext(): WsContext | undefined;
    viewRoot(root: string | null): void;
  };
  /** The hand-off rows: the card routes answer them here. */
  handoffRows: HandoffRows;
  answerClassifierCard(t: ThreadRuntime, callId: string, answers: CardAnswers | undefined, tool?: string): Promise<SubmitAck>;
}

/**
 * Unified Extension API for Wolfpack.
 *
 * Extensions implement this interface once, and the harness adapts it
 * to the appropriate runtime (pi or pi-durable).
 *
 * This provides:
 * - Single source of truth per extension
 * - Runtime-agnostic extension development
 * - Consistent tooling and bundling
 */
import { Type } from "@earendil-works/pi-ai";
import type { ModelTable } from "../models/tiers.js";
import type { Card, CardAnswers } from "@wolfpack/protocol";

// Re-export Type for extension authors
export { Type };

// TypeBox types (used by pi-ai)
type TObject = ReturnType<typeof Type.Object>;

// ─── Tool Types ────────────────────────────────────────────────────────────

export interface ToolContext {
  /** Current working directory */
  cwd: string;
  /** Wolf den path */
  wolfDen: string;
  /** Wolf name */
  wolfName: string;
  /** Conversation ID (1 = root, >1 = subagent) */
  conversationId: number;
  /** Present under the durable runtime once the engine is open (same reader the hooks get). */
  conversation?: ConversationReads;
}

export interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
  /**
   * Ask the operator a question: the card ends the turn and waits for an answer, which starts the next turn.
   * `content` is the model-facing placeholder for this call. A tool that sets `card` must declare `raisesCard`.
   */
  card?: Card;
  /**
   * End the round after this result without raising a card (e.g. a duplicate call pointing at the card already
   * pending). For tools that declare `raisesCard`: the card guard then ends the mixed round around it. A card result
   * always ends the turn by itself.
   */
  endTurn?: boolean;
}

/** `A` is the type of the arguments `execute` receives (the model's JSON, already checked against `parameters`). */
export interface Tool<A = unknown> {
  name: string;
  description: string;
  parameters: TObject;
  /** The tool can return a `card`; the runtime then ends the whole round, even when it ran beside other tools. */
  raisesCard?: boolean;
  execute: (args: A, context: ToolContext) => Promise<ToolResult>;
}

// ─── Section Types ─────────────────────────────────────────────────────────

export interface Section {
  /** Section identifier (used in system prompt) */
  name: string;
  /** Render function - return undefined to omit section */
  render: (context: SectionContext) => string | undefined | Promise<string | undefined>;
  /**
   * Volatile text (changes mid-conversation). Under the durable runtime the conversation keeps the text it first showed, so
   * the prompt prefix stays byte-stable for caching; later changes reach the model as a one-line "Context update" notice
   * (context-notice.ts). Ignored by the pi runtime.
   */
  frozen?: boolean;
  /** Side-effect-free render the notice uses to re-read a frozen section between requests (no one-shot clears, no fetches). Default: `render`. */
  peek?: (context: SectionContext) => string | undefined | Promise<string | undefined>;
}

export interface SectionContext {
  wolfDen: string;
  wolfName: string;
  /** The conversation the prompt is being prepared for (pi-durable PromptInput.conversationId). */
  conversationId: number;
  /** Present under the durable runtime once the engine is open. */
  conversation?: ConversationReads;
}

// ─── Hook Types ────────────────────────────────────────────────────────────

export interface AssistantMessage {
  content: Array<{ type: "text"; text: string } | { type: "toolCall"; name: string; arguments: unknown } | { type: "thinking"; thinking: string }>;
}

/**
 * What kind of conversation a hook fired in, from its pi-durable ConversationRecord:
 * - root: no parent, not task-owned;
 * - fork: a user fork (`parent` link), with the root of its lineage;
 * - task: task-owned (`owner` link: a subagent). Never captures, never binds.
 */
export type ConversationClass =
  | { kind: "root" }
  | { kind: "fork"; parentConversationId: number; /** Inclusive parent entry the fork inherits through. */ forkedAt: number; lineageRoot: number }
  | { kind: "task"; taskId: number; ownerConversationId: number };

/** One model message a conversation appended (pi-ai Message: user / assistant / toolResult), with its entry id. */
export interface ConversationMessage {
  entryId: number;
  message: { role: string; content?: unknown };
}

export interface CardLookup {
  callId: string;
  card: Card;
  /** `dismissed`: superseded by a plain message; `skipped`: the operator skipped it (never a yes: `answers` is absent). */
  status: "pending" | "answered" | "skipped" | "dismissed";
  answers?: CardAnswers;
  /** A user-role entry (the owner's, a system notice, a sub-agent report) or another card's answer came after this card's answer. */
  answerSuperseded?: boolean;
  laterResults: ConversationMessage[];
}

/** The hook's conversation, read from the durable store. */
export interface ConversationReads {
  classify(): Promise<ConversationClass | undefined>;
  /** Classify another conversation of this wolf (binding resolves a task through its owner). */
  classifyOther?(conversationId: number): Promise<ConversationClass | undefined>;
  /** Own messages with entry id > `afterEntryId`, oldest first (a fork's inherited history is excluded). */
  messagesSince(afterEntryId?: number): Promise<ConversationMessage[]>;
  /**
   * The newest card raised by `tool` that `matches`, read from the structured transcript (not model text). `status`:
   * pending (raised, nothing since), answered (with the stored answers), dismissed (a plain user message came first).
   * `laterResults` are this tool's other results after the card, newest first (e.g. to see the answer was acted on).
   * Scans newest-first and stops at the hit; a card beyond a bounded history counts as never raised.
   */
  latestCard?(tool: string, matches: (card: Card) => boolean): Promise<CardLookup | undefined>;
  /** Run `fn` once when the engine closes (to clear timers). */
  onEngineClose?(fn: () => void): void;
  /** The host runs its own interval consolidation timer: don't start another. */
  hostConsolidationTimer?: boolean;
}

export interface HookContext {
  wolfDen: string;
  wolfName: string;
  conversationId: number;
  /** Present under the durable runtime once the engine is open. */
  conversation?: ConversationReads;
}

export interface Hooks {
  /** Called after each assistant response */
  afterResponse?: (message: AssistantMessage, context: HookContext) => void | Promise<void>;
  /**
   * Called before a durable conversation compacts, after the range is selected and before it is summarized. Awaited:
   * compaction waits, so what it is about to replace can be captured first. Runtime: durable only. Returning nothing
   * lets the default summarizer run.
   */
  beforeCompact?: (compaction: { reason: "manual" | "threshold" | "overflow"; signal?: AbortSignal }, context: HookContext) => void | Promise<void>;
}

// ─── Shared State Types ────────────────────────────────────────────────────

/** Button configuration for Telegram inline keyboards */
export interface TelegramButton {
  text: string;
  callbackData: string;
}

/** Reply keyboard configuration */
export interface ReplyKeyboard {
  keyboard: string[][];
  oneTime?: boolean;
  resize?: boolean;
  placeholder?: string;
}

/** Attachment with path and filename */
export interface TelegramAttachment {
  path: string;
  fileName: string;
}

/** Shared state for telegram extension/client coordination */
export interface TelegramSharedState {
  /** Queued inline buttons by conversation ID */
  queuedButtons: Map<string, TelegramButton[][]>;
  /** Queued reply keyboards by conversation ID */
  queuedReplyKeyboards: Map<string, ReplyKeyboard>;
  /** Queued reactions by conversation ID */
  queuedReactions: Map<string, string>;
  /** Queued file attachments by conversation ID */
  queuedAttachments: Map<string, TelegramAttachment[]>;
  /** Valid reaction emojis */
  validReactions: Set<string>;
  /** Direct Bot API access for pin/edit/unpin. Injected by harness after bot creation. */
  botApi?: {
    sendMessage(chatId: number, text: string, parseMode?: string): Promise<number>;
    pinChatMessage(chatId: number, messageId: number): Promise<void>;
    unpinChatMessage(chatId: number, messageId: number): Promise<void>;
    editMessageText(chatId: number, messageId: number, text: string, parseMode?: string): Promise<void>;
    getChatId(): number | undefined;
    getLastMessageId(): number | undefined;
  };
}

// ─── Extension Definition ──────────────────────────────────────────────────

export type Runtime = "pi-durable";

/** Context passed to extension factory */
/** Sweep manager for librarian mode */
export interface SweepManager {
  getStatus(): SweepStatus;
  isRunning(): boolean;
  start(): Promise<{ started: boolean; reason?: string }>;
}

export interface SweepStatus {
  state: "idle" | "running" | "completed" | "failed";
  startedAt?: string;
  completedAt?: string;
  progress?: string;
  result?: {
    processed: number;
    created: number;
    merged: number;
    rejected: number;
    parked: number;
    remaining: number;
    duration: number;
  };
  error?: string;
}

export interface ExtensionContext {
  /** Wolf den path */
  wolfDen: string;
  /** Wolf name */
  wolfName: string;
  /** Subscribed domains */
  domains: string[];
  /** Full wolf config (for advanced use) */
  wolfConfig: Record<string, unknown>;
  /** Effective env (sandbox redirect applied). Default: process.env. */
  env?: NodeJS.ProcessEnv;
  /**
   * The wolf's resolved model table (models file + wolf.yaml `tiers:` overrides). Hosts that resolve one (wolfd) hand it
   * over so engine steps use the same models as the wolf; absent, extensions load the table from env as before.
   */
  modelTable?: ModelTable;
  /** Shared telegram state (if telegram is enabled) */
  telegram?: TelegramSharedState;
  /** Sweep manager (if librarian mode is enabled) */
  sweep?: SweepManager;
  /** The wolf's workspace directory (where its tools run). Absent in hosts that have none. */
  workspace?: string;
  /** What the host offers the model beside this extension; absent means nothing beyond the plain tools. */
  capabilities?: HostCapabilities;
}

/** Explicit host capability signals (never inferred from a UI flag). */
export interface HostCapabilities {
  /**
   * The host installs a card-raising `ask` (wolfd: paged single/multi/confirm/free/slider questions; the answers arrive as the next submission). Interactive flows may interview the user through it.
   * Host-level: it says wolfd serves the console card protocol, NOT that the current conversation has an operator
   * (a task-owned conversation, e.g. a subagent, has none). Callers that need the latter combine it with their own
   * conversation check (ticket 5: "askCards and not task-owned").
   */
  askCards?: boolean;
}

/**
 * Context handed to an extension's `lifecycle.start`. Runtime-agnostic: the
 * harness fills it after Telegram is up, so `telegram.botApi` is populated.
 */
export interface LifecycleContext {
  /** Wolf den path */
  wolfDen: string;
  /** Wolf name */
  wolfName: string;
  /** The extension's own wolf.yaml block (`<name>:`), `{}` when absent */
  config: Record<string, unknown>;
  /** Shared telegram state (if telegram is enabled) */
  telegram?: TelegramSharedState;
  /**
   * Send a message to the owner's Telegram chat. Resolves false when there is
   * no Telegram or no chat yet (the owner hasn't written), true once sent.
   */
  send(text: string): Promise<boolean>;
}

/** Long-running behavior of an extension: timers, watchers, pings. */
export interface ExtensionLifecycle {
  /** Called once the harness is up (after Telegram starts). */
  start?(ctx: LifecycleContext): void | Promise<void>;
  /** Called on shutdown, in reverse start order. Errors are logged, not thrown. */
  stop?(): void | Promise<void>;
}

/** Passed to `Extension.onEngineReady`. `hostConsolidationTimer` is true when the host runs its own timer. */
export interface EngineReadyInfo {
  hostConsolidationTimer: boolean;
  onEngineClose(fn: () => void): void;
}

export interface Extension {
  /** Unique extension name */
  name: string;

  /** Which runtimes this extension supports. Omit for both. */
  runtimes?: Runtime[];

  /** Tools provided by this extension */
  tools?: Tool<any>[];

  /** System prompt sections */
  sections?: Section[];

  /** Lifecycle hooks */
  hooks?: Hooks;

  /** Start/stop hooks for background work (timers, watchers) */
  lifecycle?: ExtensionLifecycle;

  /**
   * Durable hosts only (they have no `lifecycle.start`): called once when the wolf's engine is attached, i.e. at boot
   * rather than on the first conversation event. `hostConsolidationTimer` is true when the host runs its own timer.
   */
  onEngineReady?(info: EngineReadyInfo): void;
}

/** Extension factory function signature */
export type ExtensionFactory<TConfig = unknown> = (config: TConfig, context: ExtensionContext) => Extension;

// ─── Builder Functions ─────────────────────────────────────────────────────

/**
 * Define an extension using the unified interface.
 */
export function defineExtension(ext: Extension): Extension {
  return ext;
}

/**
 * Define a tool with type-safe parameters.
 */
export function defineTool<A = unknown>(tool: Tool<A>): Tool<A> {
  return tool;
}

/**
 * Define a system prompt section.
 */
export function section(
  name: string,
  render: (context: SectionContext) => string | undefined | Promise<string | undefined>,
  opts: { frozen?: boolean; peek?: Section["peek"] } = {},
): Section {
  return { name, render, ...(opts.frozen ? { frozen: true } : {}), ...(opts.peek ? { peek: opts.peek } : {}) };
}

/**
 * Check if an extension supports a given runtime.
 */
export function supportsRuntime(ext: Extension, runtime: Runtime): boolean {
  if (!ext.runtimes || ext.runtimes.length === 0) {
    // No runtimes specified = supports all
    return true;
  }
  return ext.runtimes.includes(runtime);
}

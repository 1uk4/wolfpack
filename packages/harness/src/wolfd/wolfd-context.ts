/**
 * What route modules see of the daemon: the ports (taken from the accessors once, in the WolfdServer constructor) plus the wolf
 * state the migrated handlers need. It grows per migrated route family; handlers never import `server.ts`.
 */
import type { CardAnswers, SubmitAck, ThreadTier, WolfSummary } from "@wolfpack/protocol";
import type { HubPort } from "./ports/hub.js";
import type { KbPort } from "./ports/kb.js";
import type { MemoryPort } from "./ports/memory.js";
import type { UsagePort } from "./ports/usage.js";
import type { WorkspacePort } from "./ports/workspace.js";
import type { PromptBlock } from "./context.js";
import type { ToolInfo } from "./prompt-catalog.js";
import type { ThreadRuntime } from "./thread.js";
import type { WolfSettingsStore } from "./wolf-settings.js";

/** The slice of WolfServerOptions the migrated handlers read (WolfServerOptions satisfies it). */
export interface WolfdRouteOptions {
  configFile?: string;
  env?: NodeJS.ProcessEnv;
  wolfHome?: string;
  workspace?: string;
  identityFile?: string;
  promptBlocks?: readonly PromptBlock[];
  toolInfos?: readonly ToolInfo[];
  restart?: () => void;
  restartMinUptimeMs?: number;
  uptimeMs?: () => number;
  tierModels?: Partial<Record<ThreadTier, string>>;
  tierProviders?: Partial<Record<ThreadTier, string>>;
}

export interface WolfdContext {
  name: string;
  opts: WolfdRouteOptions;
  hub: HubPort;
  workspace: WorkspacePort;
  usage: UsagePort;
  kb: KbPort;
  memory: MemoryPort;
  /** Closures over private WolfdServer state (the settings store is shared with the color field and the memory settings routes). */
  settingsStore(): WolfSettingsStore | undefined;
  subagentCaps(): { perWolf: number; perHost: number } | undefined;
  wolfSummary(): WolfSummary;
  /** Pending cards across every thread of this wolf. */
  pendingCards(): unknown[];
  checkThread(id: string): ThreadRuntime;
  assertOpen(t: ThreadRuntime): Promise<void>;
  answerClassifierCard(t: ThreadRuntime, callId: string, answers: CardAnswers | undefined, tool?: string): Promise<SubmitAck>;
}

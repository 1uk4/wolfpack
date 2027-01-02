/** Official engine surface. Import from here; pi-durable types stay inside this directory. */
export {
  openWolfEngine,
  EngineBusyError,
  type WolfEngine,
  type WolfEngineOptions,
  type EngineConversation,
  type EngineWatch,
  type ConfigureOptions,
  type SubmitOptions,
  type SubmitResult,
  type WhenBusy,
  type ThinkingLevel,
} from "./engine.js";
export {
  createEventMapper,
  mapEngineEvents,
  stampEvent,
  tail,
  type EngineEvent,
  type EngineSnapshot,
  type EventMapper,
  type MappedEvent,
  type ResyncDraft,
  type StampContext,
  type ThreadEventDraft,
} from "./events.js";
export { FRESH_START_COMPACTING, FRESH_START_WORKING, FreshStartRefused, type FreshStartRequest } from "./fresh-start.js";
export { backupSessionStore, findBackup, type BackupOptions, type BackupResult } from "./backup.js";
export type { DrainGate, DrainHold, DrainRequest, DrainStatus, DrainWait } from "./drain-gate.js";
export { engineVersion } from "./version.js";
export { createConversationReader, conversationReaderFor, type ConversationReader } from "./conversation-reader.js";
/** @internal the background Context the engine calls pi-durable with; for tests driving `WolfEngine.harness`. */
export { BACKGROUND_CONTEXT as ENGINE_CONTEXT } from "@earendil-works/chord/context";
export { createObjectsExtension, type FrameOptions, objectFromCall, pinFromCall, PIN_TOOL, type ObjectCall } from "./objects.js";
export {
  CARD_ANSWER_KIND,
  USER_ENTRY_KIND,
  CARD_DETAILS_KEY,
  cardAnswerEntry,
  cardOfToolMessage,
  cardResult,
  clipText,
  confirmCard,
  pagedCard,
  createCardGuardExtension,
  type CardGuard,
  type CardAnswerData,
} from "./cards.js";

/**
 * @wolfpack/memory — the complete memory system.
 *
 * Agent-agnostic. Provides:
 *   - Observer: extract observations from conversation
 *   - Ledger: append-only observation buffer with fold/tombstone
 *   - Session memory: per-session topic files and journey
 *   - Den: wolf-level persistent memory
 *   - Consolidation: session → den promotion
 *   - Auto-claims: den → Librarian submission
 *   - Orchestrator: coordinates the full lifecycle
 *   - Runtime interface: what any agent platform implements
 */

// Runtime interface — implement this for your agent
export type { AgentRuntime, ConversationChunk, LedgerEntry, MemoryEvent, MemoryEventHandler } from "./pool/runtime.js";

// What the observer reads of a session branch (and what it must skip)
export { serializeBranchEntries, chunkSerialized } from "./consolidation/serialize-branch.js";

// Orchestrator — the main API
export {
  createOrchestrator,
  DEFAULT_CONFIG,
  shouldFlushWorkLog,
  WORK_LOG_FLUSH_COUNT,
  WORK_LOG_FLUSH_AGE_MS,
  type MemoryOrchestrator,
  type OrchestratorConfig,
  type BoundWork,
} from "./consolidation/orchestrator.js";

// Observer
export {
  observe,
  buildObserverPrompt,
  ObserverResultSchema,
  RawObservationSchema,
  type RawObservation,
  type ObserverResult,
  type ObserveOptions,
  type ObserveResult,
  buildDomainContext,
} from "./observer/index.js";

// Ledger
export {
  foldLedger,
  poolTokens,
  selectPromotionOverflow,
  sortObservations,
  type Observation,
  type ObservationsRecorded,
  type ObservationsDropped,
  type CostRecord,
  type LedgerEvent,
  type FoldedLedger,
} from "./ledger/index.js";

// Session memory
export {
  sessionMemoryRoot,
  readTopics,
  readJourney,
  writeTopic,
  renderIndex,
  evictOldTopics,
  restoreEvicted,
  setAsideEvicted,
  readEvictedTopics,
  DEFAULT_MAX_TOPICS,
  listSessionIds,
  type TopicFile,
} from "./session/index.js";

// Den (wolf-level memory)
export {
  readDenTopics,
  readArchivedDenTopics,
  readResendTopics,
  type ArchivedDenTopic,
  readDenJourney,
  writeDenTopic,
  gateDenTopic,
  readPlacedDenTopics,
  readDenTopicStates,
  writeDenJourney,
  getConsolidatedSessions,
  markSessionConsolidated,
  ensureDenDirs,
  type DenTopic,
  type DenConfig,
} from "./den/den.js";

// Consolidation (session → den)
export { consolidateSession, type ConsolidateOptions, type ConsolidateResult } from "./consolidation/consolidate.js";

// Den index
export { renderDenIndex } from "./den/den-index.js";

// Consolidation schemas
export { ConsolidationResultSchema, type ConsolidationResult, type TopicAction } from "./pool/schemas.js";

// Crawl — deterministic corpus ingestion (reproduce the pipeline across time).
export * from "./crawl/index.js";

// Work Memory — unified work item lifecycle
export * from "./work/index.js";

// Session-consolidation prompt (durable runtime consolidates its pool into session topics with the same prompt)
export { SESSION_CONSOLIDATION_USER_PROMPT } from "./config/prompts/consolidations.js";
export { fillPromptTemplate } from "./config/prompts/template.js";

// Prompt context — shared rendering for system prompt injection
export { denContextIntro, renderDenContext, renderRetiredContext, renderKbAccess } from "./den/prompt-context.js";

// Den reconcile — archive den topics the KB has absorbed (receipt-driven)
export {
  reconcileDen,
  isAbsorbed,
  absorbedEntryIds,
  kbOutcome,
  denTopicStates,
  describeStatus,
  denArchiveDir,
  type DenTopicStatus,
  type DenTopicState,
  type ReconcileResult,
} from "./den/den-reconcile.js";

export { nearestHits, type KbPort, type NearestHit, type NearestQuery, type LintInput, type SubmitInput, type SubmitReceipt } from "./kb-port/kb-port.js";

// Distill — convert den topics into KB-grade contributions at promote
export {
  promoteTopics,
  distillTopic,
  readDistillRecord,
  DistillOutputSchema,
  existingFor,
  subscribedDomain,
  envDomains,
  resetNoDomainsWarning,
  type PromoteTopic,
  type PromoteOptions,
  type PromoteStats,
  type DistillInput,
  type DistillResult,
  type DistillRecord,
  type DistilledContribution,
} from "./den/distill.js";
export { runInTurnContext, currentTurnContext, turnActorHeaders, THREAD_ID_HEADER, SUBAGENT_HEADER, type TurnContext } from "./den/turn-context.js";
export { TOPIC_SOFT_CAP } from "./consolidation/consolidate.js";
export { refuseTagged } from "./den/tag-guard.js";

// Work Record — curated per-item knowledge kept in the work item itself
export {
  consolidateWorkRecords,
  HttpWorkRecordStore,
  extractRecord,
  withoutRecord,
  replaceRecordSection,
  renderRecord,
  WorkRecordSchema,
  RECORD_HEADING,
  RECORD_CAP,
  DOCUMENT_CAP,
  renderWorkingDocument,
  renderFeatureRecord,
  renderFeatureView,
  type FeatureViewTask,
  type WorkRecord,
  resolveSources,
  findRecordLine,
  recordLines,
  type RenderedLine,
  type WorkRecordStore,
  type WorkRecordItem,
  type WorkObservation,
  type WorkRecordOutcome,
  type ConsolidateWorkOptions,
} from "./work-log/work-record.js";
export { appendWorkLog, LOG_FULL, type AppendWorkLogOptions, type WorkLogObservation, type WorkLogOutcome } from "./work-log/work-log.js";
export { scanSecrets, scanSecretsForCrawl, looksSecretForCrawl, type SecretScan } from "@wolfpack/kb-core";

// Resend (the librarian rebuild from scratch)
export { readResendSet, resendDenTopics, type ResendSet } from "./den/resend.js";

// Thread focus (replaces the per-conversation binding files) and the per-conversation auto-ship setting
export { stampMessage, readStamps, type StampedFocus } from "./den/focus-stamps.js";
export { createFocusStore, type FocusStore } from "./den/focus-store.js";
export {
  readFocus,
  listFocused,
  threadOfConversation,
  readFocusOfConversation,
  writeEndedNotice,
  peekEndedNotice,
  clearEndedNotice,
  takeEndedNotice,
  readFeatureClosed,
  type Focus,
  type EndedNotice,
  type ClosedMarker,
} from "./den/focus-file.js";
export { readThreadAutoShip, readThreadAutoShipSetting, readThreadAutonomy, writeThreadAutonomy } from "./den/thread-settings-file.js";

export {
  WorkPendingState,
  appendDiscarded,
  appendArchive,
  readArchive,
  findArchived,
  archivePath,
  discardLogPath,
  readPendingSummary,
  sweepPending,
  dueKeys,
  poolDir,
  type PendingCause,
  type ArchiveEntry,
  type ArchiveItem,
  type ArchiveOutcome,
} from "./work-log/work-pending.js";
export { withPoolLock, type PoolLockOptions } from "./pool/pool-lock.js";
export { createPromotedLedger, type PromotedLedger } from "./graduation/promoted.js";
export { writeFileAtomic } from "./pool/atomic-write.js";
export { placeFor } from "./den/filing.js";
export {
  LAYOUT_FOCUS_V1,
  RESERVED_DIRS,
  denLayout,
  isValidWorkspaceName,
  layoutMarkerPath,
  listPlaces,
  parsePlace,
  placeDir,
  placeKey,
  writeLayoutMarker,
  type DenLayout,
  type Place,
} from "./den/layout.js";
export {
  changedSince,
  consolidateStatePath,
  indexLine,
  readConsolidateState,
  recordBlindDrop,
  renderExistingSection,
  topicHash,
  writeConsolidateState,
  type ConsolidateState,
  type ExistingSection,
  type SectionTopic,
} from "./den/existing-section.js";
export {
  ACTIVE_HOURS_RETENTION_DAYS,
  activeHoursFile,
  activeHoursSince,
  hourKey,
  readActiveHours,
  recordOwnerMessage,
  seedActiveHours,
} from "./pool/active-hours.js";
export { readRoutingIndex, recordReject, recordRouting, routingHint, subjectKey, type RoutingIndex, type RoutingSubject } from "./den/routing-index.js";
export { reconcileAbsorbed } from "./den/absorbed.js";
export {
  QUIET_ACTIVE_HOURS,
  RETIRED_DIR,
  TOPICS_BYTE_CAP,
  TOPIC_CHAR_CAP,
  enforceByteCap,
  setKeepLocal,
  isQuiet,
  retireTopic,
  runPromotePass,
  targetHint,
  topicActivity,
  type PassDeps,
  type PassOptions,
  type PassResult,
  type PassTrigger,
  type TopicOutcome,
} from "./consolidation/promote-pass.js";
export { dailyPassDue, markDailyPass, readPromoteState, updateTopicState, type PromoteState, type TopicPromoteState } from "./pool/promote-state.js";
export { observationHash, observationIds, type ObservationIdFields } from "./pool/observation-id.js";
export {
  CHILDREN_CAP,
  LOG_TAIL,
  shapeWorkList,
  shapeWorkRecord,
  toWorkChild,
  withoutLog,
  logTail,
  type ShapeWorkItem,
  type ShapedWorkChild,
  type ShapedWorkListItem,
  type ShapedWorkRecord,
} from "./work-log/work-shape.js";
export { parseRecordLines, stripSources, lineRef, numberRecordLines, formatSources, SOURCE_CAP, type RecordLine, type SourceRef } from "@wolfpack/work/node";

// Every memory prompt template and stage text (the Prompts page lists them read-only)
export * from "./config/prompts/index.js";

// Read-only den and work reads behind the wolfd memory routes
export {
  InvalidCursorError,
  isTopicId,
  parseOffsetCursor,
  memoryState,
  pooledKeys,
  readMemoryObservations,
  readMemoryStatus,
  readMemoryTopic,
  readSessionTopics,
  resetObservationProbeCache,
  setTopicKeepLocal,
  type MemoryReadConfig,
  type MemoryStateInput,
} from "./read/memory-read.js";
export {
  fetchWorkItem,
  fetchWorkSources,
  isWorkId,
  readBound,
  readWorkList,
  readWorkRecord,
  type WorkListResult,
  type WorkRecordResult,
} from "./read/work-read.js";
export { forgetWorkRead, recentWorkItem, shareWorkReads, sharingWorkReads } from "./read/work-share.js";
export { readMemoryNode, readMemoryTree, resetWorkLookupCache } from "./read/memory-tree.js";

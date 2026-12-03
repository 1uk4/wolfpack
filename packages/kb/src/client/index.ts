/**
 * @wolfpack/kb/client — the wolf side. Deterministic file I/O ONLY.
 *
 * MUST NOT import ../librarian or @wolfpack/engine's LLM surface. This is the
 * structural guarantee that wolves carry no pipeline, no embeddings, no LLM.
 */
export { emitDelta, tryEmitDelta, renderContribution, contributionFileName, isTrivialRepromote, type EmitDeltaInput } from "./emitDelta.js";
export { nearestEntries, type NearestEntry } from "./nearest.js";
export { assessTopic, isTrivialChange, normalizeBody, LOG_SCORE_THRESHOLD, type TopicQuality } from "./topicQuality.js";
export {
  resolveWorkItem,
  parseWorkFile,
  setWorkLedgerCache,
  workFoldCount,
  listWorkItems,
  commitWorkItem,
  parseWorkRevision,
  countWorkRevisions,
  readWorkRevisions,
  recordWorkContent,
  isLegacyInboxFile,
  deleteWorkItemFile,
  readWorkLedger,
  appendWorkLedger,
  withLedgerAttribution,
  type LedgerAttribution,
  runWorkTransaction,
  flushWorkTransaction,
  type WorkTransaction,
  loadWorkState,
  type ResolvedWorkItem,
} from "./work-store.js";
export {
  createWork,
  stageWork,
  assignWork,
  linkWork,
  unlinkWork,
  setCriteria,
  retitleWork,
  scheduleWork,
  setStanding,
  deleteWork,
  moveWork,
  graduateWork,
  archiveWork,
  migrateArchivedStages,
  queryWork,
  filterWork,
  getWorkTree,
  type CreateWorkInput,
  type CreateWorkResult,
  type DeleteWorkResult,
  type WorkQuery,
} from "./work-ops.js";
export {
  type WorkItem,
  type WorkId,
  type WolfId,
  type WorkEvent,
  type LinkRel,
  assertAdvanceable,
  STAGE_ORDER,
  STAGE_PHASES,
  isDoneStage,
  isCompleteStage,
  isComplete,
  KB_WORKSPACE,
  isBindable,
  roleOfWorkKind,
  kindsOfRole,
  kindOfRole,
  activeStageName,
  phaseOfWorkStage,
  stageNameOfPhase,
  doneStageName,
  followsIntoActiveStage,
  isReadyToGraduate,
  isGraduatable,
  planStart,
  placementError,
  dependencyError,
  WORK_LINK_RELS,
  foldWork,
  projectWork,
  parseWorkEvent,
  WorkId as WorkIdSchema,
  WolfId as WolfIdSchema,
} from "../schema/work.js";
export type { Phase, WorkspaceShape } from "@wolfpack/work";
export { kbSearch, mirrorSearch, type KbHubTarget, type KbSearchRequest } from "./search.js";
export { createKbPort, type KbPortOptions } from "./port.js";
export { readReceipts, type ReceiptsQuery, type ReceiptsResult } from "./receipts.js";
export { checkContributions, hubReadReason, type CheckQuery, type CheckResult } from "./check.js";

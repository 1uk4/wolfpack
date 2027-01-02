/**
 * @wolfpack/memory/work — Work item lifecycle integration
 *
 * Unified system for:
 * - Stage-aware context injection
 * - Stage transition detection + confirmation prompts
 * - File observation during work sessions
 * - Task completion summarization
 * - Feature/initiative graduation to KB
 */

// Stage detection and transitions
export { detectTransition, extractTransitionContext, type TransitionSignal, type BreakdownSuggestion } from "./stage-detection.js";

// Ship policy (confirm vs. auto for agent loops)
export { resolveShipPolicy, shouldConfirmShip, type ShipPolicy } from "@wolfpack/work/node";

// /task workspace browser (pure state + key reducer)
export {
  initialState,
  reduce,
  leftRows,
  rightRows,
  rightTree,
  dependencyTree,
  relatedTo,
  firstTask,
  progress,
  isBlocked,
  type SelectorState,
  type SelectorKey,
  type SelectorEffect,
  type LeftRow,
  type TaskRow,
  type Pane,
  isIdeasFolder,
  ideaCount,
} from "./selector.js";

// Workspace context for the agent
export { workspaceHeader } from "./workspace.js";

// File observation
export {
  startFileTracking,
  stopFileTracking,
  recordFileChange,
  getFileSession,
  summarizeFileChanges,
  groupFilesByDirectory,
  detectPatterns,
  type FileChange,
  type WorkFileSession,
  type WorkPattern,
} from "@wolfpack/work";

export { finalFeaturePass, runFinalPass, type FinalPassResult } from "./final-pass.js";
export { compactRecord } from "./compact.js";
export { tidyRecord, finalPassId, type TidyRecordResult } from "./record-tidy.js";
export { distillTaskToFeature, sweepPendingDistills, type SweepClient, type ShipDistillResult } from "./ship-distill.js";

// Rollup (child → parent feature body)
export {
  extractDistilled,
  upsertRollupBlock,
  recomputeTotals,
  parseKeyedValue,
  sumKeys,
  rollupToParent,
  WorkConflictError,
  hasRollupZone,
  stripRollupMarkers,
  totalsSummary,
  ensureOutcomesZone,
  outcomesText,
  totalsText,
  totalsValues,
  withoutRollup,
  OUTCOMES_HEADING,
  type ChildMeta,
  type ParsedValue,
  type RollupClient,
} from "./rollup.js";

// Graduation
export {
  canGraduate,
  readyToGraduate,
  readinessOf,
  archiveSet,
  initiativeOf,
  buildGraduationInput,
  previewGraduation,
  renderGraduationPreview,
  confirmGraduation,
  prepareGraduation,
  drainScope,
  loadGraduationScope,
  graduationDistillInput,
  graduationExistingQuery,
  assembleGraduationPreview,
  type GraduationDistillRequest,
  type DrainWork,
  type GraduationInput,
  type GraduationClient,
  type DirectGraduationClient,
  type GraduationPreview,
  type PreviewContribution,
  type ConfirmedGraduation,
} from "./graduate.js";

// Session tracking + summarization (prompt text lives in config/prompts/tasks.ts)
export {
  getStageContext,
  onWorkBound,
  addWorkObservation,
  addWorkNote,
  addStageChange,
  getWorkSession,
  summarizeTask,
  TaskSummaryResult,
  embedTaskInParent,
  areAllChildrenComplete,
  processWorkEvent,
  type WorkSession,
  type SummarizeTaskInput,
  type SummarizeTaskResult,
  type WorkEventContext,
} from "../work-log/work-memory.js";

// A feature follows its tasks into build
export { syncFeatureStage, type StageSyncClient } from "./stage-sync.js";

// Binding: rules text, unbound notice, auto-bind, heads-up
export {
  UNBOUND_CONTEXT,
  BINDING_RULES,
  GRADUATION_RULES,
  completeLine,
  unboundCompleteNotice,
  shouldBindOnCreate,
  notBoundReason,
  bindingLabel,
  createSerial,
  readyBoundContext,
  readyBoundReply,
  headsUp,
  withHeadsUp,
  recordFeatureId,
  type AutoBindInput,
} from "./binding.js";

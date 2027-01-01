/**
 * The den reads and the graduation ledger as wolfd services see them. Services import this interface only; `adapters/memory.ts`
 * builds it on `@wolfpack/memory`. Only the methods wolfd uses. Types only: the type imports below are `@wolfpack/memory`'s own signatures.
 */
import type {
  createPromotedLedger,
  fetchWorkItem,
  fetchWorkSources,
  isTopicId,
  isWorkId,
  memoryState,
  pooledKeys,
  readBound,
  readMemoryNode,
  readMemoryObservations,
  readMemoryStatus,
  readMemoryTopic,
  readMemoryTree,
  readSessionTopics,
  readWorkList,
  readWorkRecord,
  setTopicKeepLocal,
} from "@wolfpack/memory";

export type { MemoryReadConfig, PromotedLedger } from "@wolfpack/memory";

export interface MemoryPort
  extends
    Pick<
      typeof import("@wolfpack/memory"),
      | "parseOffsetCursor"
      | "buildDomainContext"
      | "indexLine"
      | "readConsolidateState"
      | "readTopics"
      | "refuseTagged"
      | "ACTIVE_WORK_CONTEXT_HEADER"
      | "ConsolidationResultSchema"
      | "CRAWL_CONSOLIDATION_USER_PROMPT"
      | "CRAWL_JOURNEY_USER_PROMPT"
      | "CRAWL_OBSERVER_USER_PROMPT"
      | "CrawlTopicSchema"
      | "GRADUATION_RULES"
      | "denContextIntro"
      | "DistillOutputSchema"
      | "JourneyResultSchema"
      | "LIVE_OBSERVER_USER_PROMPT"
      | "ObserverResultSchema"
      | "PACK_ALREADY_KNOWS_RUNNING_DIGEST_TEMPLATE"
      | "STAGE_CONTEXT"
      | "SUCCESS_CRITERIA_LINE"
      | "TASK_SUMMARY_SYSTEM"
      | "TaskSummaryResult"
      | "WorkRecordSchema"
      | "readDenTopics"
      | "observationIds"
      | "dueKeys"
      | "sweepPending"
      | "runInTurnContext"
      | "shareWorkReads"
      | "InvalidCursorError"
      | "recordOwnerMessage"
      | "readFeatureClosed"
      | "writeThreadAutonomy"
    >,
    Pick<
      typeof import("@wolfpack/memory/consolidation"),
      "buildConsolidationPrompt" | "markerScope" | "durableSessionTopics" | "overflowAbove" | "readPool" | "memoryPromptDefs" | "getPoolStats"
    > {
  isTopicId: typeof isTopicId;
  isWorkId: typeof isWorkId;
  memoryState: typeof memoryState;
  pooledKeys: typeof pooledKeys;
  readMemoryStatus: typeof readMemoryStatus;
  readMemoryObservations: typeof readMemoryObservations;
  readMemoryTopic: typeof readMemoryTopic;
  readSessionTopics: typeof readSessionTopics;
  setTopicKeepLocal: typeof setTopicKeepLocal;
  readMemoryTree: typeof readMemoryTree;
  readMemoryNode: typeof readMemoryNode;
  /** The hub's work item (`work.get`) and the item pages and lists built on it. */
  fetchWorkItem: typeof fetchWorkItem;
  fetchWorkSources: typeof fetchWorkSources;
  readBound: typeof readBound;
  readWorkList: typeof readWorkList;
  readWorkRecord: typeof readWorkRecord;
  /** The claimed-once ledger of graduated items already handed to the promote pass. */
  createPromotedLedger: typeof createPromotedLedger;
}

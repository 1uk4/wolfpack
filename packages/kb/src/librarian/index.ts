/**
 * @wolfpack/kb/librarian — the librarian's side. The heavy pipeline, oracles, ledger,
 * registry, embeddings. Runs ONLY where the librarian runs (the harness sweep timer or
 * the kb CLI, both through runSweepTick). Imports @wolfpack/engine. Never imported by the wolf client.
 */
export { sweep, type SweepContext, type SweepResult, type SweepEvent, type SweepTuning } from "./sweep.js";
export { readLastSweep, writeLastSweep, lastSweepFile, type LastSweep } from "../shared/last-sweep.js";
export { runSweepTick, type SweepTickOptions, type SweepTickResult } from "./tick.js";
export { defaultSweepWriter, type SweepWriter } from "./sweep-writer.js";
export { renderEntry, markProcessed } from "./commit.js";
export { renderDomainDigest } from "./domains.js";
export { syncDelivered } from "./groups.js";
export { writeSections, readSections, readSectionsShared, readSectionIndex, membershipOf, sectionOfEntry, sectionIndexOf, digestMembership, type Membership, type DigestNode, membershipReport, foldSections, sectionsFile, placeEntryIds, recordEntryMoves, syncEntryIds, ensureEntryIds, reconcileEntryIds, writeSectionsMerged, writeDomainMerged } from "../store/index.js";
export { checkMembership, type Disagreement } from "../store/index.js";
export { groupOf, anchorOf } from "../store/index.js";
export { entryDomain, survivorOf, survivorsOf, resolveAliasedEntry } from "../store/index.js";
export { acquireLease, freshLease, freshLeaseIn, readLease, wolfLeaseDirs, assertNoLiveHub, leaseFile, LEASE_FILE, LEASE_STALE_MS, type Lease, type LeaseHandle, type LeaseOwner } from "../store/index.js";
export {
  workIdOfTopic,
  parseKbNotes,
  linkNote,
  queueWorkLink,
  pendingWorkLinks,
  flushWorkLinks,
  httpNotePoster,
  type WorkLink,
  type NotePoster,
} from "./work-links.js";
export { createLibrarianEngine } from "./engine.js";
export {
  readLedger,
  readLedgerAsync,
  appendLedger,
  invalidateLedgerCache,
  seenHashes,
  foldRegistry,
} from "../store/index.js";
export { drainInbox, countPending, parseContribution, DEFAULT_LANE, type LaneOptions } from "./intake.js";
export {
  createEmbedder,
  resolveEmbedConfig,
  isNomicModel,
  embedInput,
  buildEntryVectors,
  currentEntryHashes,
  cosine,
  type Embedder,
  type CachedEmbedder,
  type EmbedConfig,
  type Vector,
} from "./embed.js";
export { type EntryVector } from "./route.js";
export { createOracles, type Oracles } from "./oracles.js";
export {
  commitEntry,
  readEntryMarkdown,
  writeReceipt,
} from "./commit.js";
export { renderRegistry } from "../store/index.js";
export {
  classifyError,
  InfraError,
  readBackoff,
  backoffRemainingMs,
  backoffDelayMs,
  noteInfraFailure,
  noteSweepSuccess,
  type BackoffState,
  type ErrorClass,
  type Alert,
} from "./backoff.js";
export { drainFile, readDrain, formatDrain, type DrainState } from "./drain.js";
export { withBudget, BudgetExceeded, park, unpark, listParked, type ParkedItem } from "./park.js";
export {
  readDeclaredDomains,
  describeGateSource,
  isDeclared,
  renderDomainIndex,
} from "./domains.js";
export { quarantine } from "./commit.js";
export { isGenericSectionLabel, hasGenericSplitSuffix } from "./section-labels.js";
export { reorg, type ReorgOptions, type ReorgResult } from "./reorg.js";
export { retireEntries, pruneEmptySections, removeEmptySection, type RetireResult, type RemoveSectionResult } from "./retire.js";
export { snapshotEntry, snapshotIfChanged, archiveRetiredEntry, copyRetiredEntry, listVersions, readVersion, type EntryVersion } from "../store/index.js";
export { retireEntryFile, readRetired, listRetired, restoreRetired, renderRetiredIndex, rebuildRetiredIndex, planRetiredFiles, migrateRetiredFromVersions, liveText, renderRetiredIndexText, type RetiredInfo, type RetiredMigration } from "../store/index.js";
export { withKbLock, KbLockBusy, kbLockFile, releaseOwnedLock } from "../store/index.js";
export {
  scanFat,
  splitFatEntry,
  splitFatAuto,
  SPLIT_FAT,
  type FatCandidate,
  type SplitFatResult,
  type SplitFatOptions,
  type SplitFatAutoOptions,
} from "./split-fat.js";
export {
  buildTreeBottomUp, type BuildTreeResult,
  placeEntry,
  splitAsParentChild,
  checkInvariants,
  shouldRecalculate,
} from "./section-tree.js";

export {
  buildActivityIndex,
  pageActivity,
  foldKbActivity,
  readIncoming,
  readSweepCurrent,
  type SweepCurrent,
  scanEntryInfo,
  scanEntryDomains,
  readEntryTitle,
  fsEntryResolver,
  listDomains,
  type BadContribution,
  type DomainActivity,
  INCOMING_STAT_CAP,
  type EntryResolver,
  UNPLACED,
  CHANGES_PER_DOMAIN,
  INCOMING_ITEMS_PER_WOLF,
  type ActivityIndex,
  type ActivityPage,
  type ActivityQuery,
  type ActivityDecision,
  type ActivityChange,
  type ActivityOutcome,
  type EntryInfo,
  type IncomingWolf,
} from "./activity.js";
export { oneLine } from "./redact.js";
export { previewToFile, applyPlanFile, loadPlanFile, serializePlan, entrySetFingerprint, PLAN_FILE_VERSION, PlanRefusedError, type PlanFile, type PlanFlags, type PreviewOptions, type ApplyOptions } from "./rebuild-plan-file.js";
export { commitRebuild, restoreRebuild, loadRebuildEntries, listRebuildBackups, engineNamer } from "./rebuild.js";
export { splitThresholdFor } from "./tree-rules.js";
export { restoreAndRender } from "./rebuild-recover.js";
export { enginePartitioner, fileSplitCache } from "./llm-split.js";
export { ancestorJudgedFile, ancestorRepairEnabled } from "./sweep-ancestors.js";
export { buildFlatKb, writeFlatEntry, type FlatKbSpec, type FlatSection, type FlatEntry } from "./flat-fixture.js";

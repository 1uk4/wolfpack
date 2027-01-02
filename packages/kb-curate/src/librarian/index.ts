/**
 * @wolfpack/kb-curate/librarian — the librarian's side. The heavy pipeline, oracles, ledger,
 * registry, embeddings. Runs ONLY where the librarian runs (the harness sweep timer or
 * the kb CLI, both through runSweepTick). Imports @wolfpack/engine. Never imported by the wolf client.
 */
export { sweep, type SweepResult, type SweepEvent } from "./sweep/sweep.js";

export { runSweepTick, type SweepTickOptions, type SweepTickResult } from "./sweep/tick.js";
export { defaultSweepWriter, type SweepWriter } from "./sweep/sweep-writer.js";
export { renderEntry } from "./produce/commit.js";
export { produceEntry } from "./produce/produce.js";
export { renderDomainDigest } from "./produce/domains.js";
export { syncDelivered } from "./produce/groups.js";
export {
  writeSections,
  readSections,
  readSectionsShared,
  readSectionIndex,
  membershipOf,
  membershipReport,
  foldSections,
  sectionsFile,
  recordEntryMoves,
  writeSectionsMerged,
  writeDomainMerged,
} from "@wolfpack/kb-store/store";

export { anchorOf } from "@wolfpack/kb-store/store";
export { entryDomain, resolveAliasedEntry } from "@wolfpack/kb-store/store";
export { acquireLease, freshLeaseIn, wolfLeaseDirs, leaseFile, type LeaseHandle } from "@wolfpack/kb-store/store";
export { httpNotePoster } from "./produce/work-links.js";
export { createLibrarianEngine } from "./state/engine.js";
export { readLedger, readLedgerAsync, appendLedger, invalidateLedgerCache, foldRegistry } from "@wolfpack/kb-store/store";
export { drainInbox, countPending, parseContribution } from "./intake.js";
export { createEmbedder, resolveEmbedConfig, isNomicModel, buildEntryVectors, type CachedEmbedder } from "./state/embed.js";

export { readEntryMarkdown } from "./produce/commit.js";
export { renderRegistry } from "@wolfpack/kb-store/store";

export { listParked, type ParkedItem } from "./state/park.js";
export { readDeclaredDomains, renderDomainIndex } from "./produce/domains.js";

export { reorg } from "./reorg/reorg.js";
export { retireEntries, pruneEmptySections, removeEmptySection } from "./reorg/retire.js";
export { snapshotIfChanged, listVersions } from "@wolfpack/kb-store/store";
export {
  readRetired,
  listRetired,
  planRetiredFiles,
  migrateRetiredFromVersions,
  liveText,
  renderRetiredIndexText,
  type RetiredMigration,
} from "@wolfpack/kb-store/store";
export { withKbLock, kbLockFile } from "@wolfpack/kb-store/store";
export { SPLIT_FAT } from "./tree/split-fat.js";

export {
  buildActivityIndex,
  buildActivityIndexAsync,
  pageActivity,
  readIncoming,
  readSweepCurrent,
  type SweepCurrent,
  scanEntryDomains,
  entryTitleFromMarkdown,
  fsEntryResolver,
  listDomains,
  UNPLACED,
  type ActivityIndex,
  type EntryResolver,
  type ActivityPage,
  type ActivityQuery,
  type Incoming,
} from "./state/activity.js";
export { oneLine } from "./produce/redact.js";
export { previewToFile, applyPlanFile, loadPlanFile, PlanRefusedError, type PlanFile, type PlanFlags } from "./rebuild/rebuild-plan-file.js";
export { loadRebuildEntries, listRebuildBackups, engineNamer } from "./rebuild/rebuild.js";

export { restoreAndRender } from "./rebuild/rebuild-recover.js";
export { enginePartitioner, fileSplitCache } from "./tree/llm-split.js";
export { ancestorJudgedFile } from "./sweep/sweep-ancestors.js";
export { buildFlatKb } from "./state/flat-fixture.js";

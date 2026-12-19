/**
 * @wolfpack/kb/librarian — the librarian's side. The heavy pipeline, oracles, ledger,
 * registry, embeddings. Runs ONLY where the librarian runs (the harness sweep timer or
 * the kb CLI, both through runSweepTick). Imports @wolfpack/engine. Never imported by the wolf client.
 */
export { sweep, type SweepResult, type SweepEvent } from "./sweep/sweep.js";

export { runSweepTick, type SweepTickOptions, type SweepTickResult } from "./sweep/tick.js";
export { defaultSweepWriter, type SweepWriter } from "./sweep/sweep-writer.js";
export { renderEntry } from "./produce/commit.js";
export { renderDomainDigest } from "./produce/domains.js";
export { syncDelivered } from "./produce/groups.js";
export { writeSections, readSections, readSectionsShared, readSectionIndex, membershipOf, membershipReport, foldSections, sectionsFile, recordEntryMoves, writeSectionsMerged, writeDomainMerged } from "../store/index.js";

export { anchorOf } from "../store/index.js";
export { entryDomain, resolveAliasedEntry } from "../store/index.js";
export { acquireLease, freshLeaseIn, wolfLeaseDirs, leaseFile, type LeaseHandle } from "../store/index.js";
export { workIdOfTopic, httpNotePoster } from "./produce/work-links.js";
export { createLibrarianEngine } from "./state/engine.js";
export { readLedger, readLedgerAsync, appendLedger, invalidateLedgerCache, foldRegistry } from "../store/index.js";
export { drainInbox, countPending, parseContribution } from "./intake.js";
export { createEmbedder, resolveEmbedConfig, isNomicModel, buildEntryVectors, type CachedEmbedder } from "./state/embed.js";

export { readEntryMarkdown } from "./produce/commit.js";
export { renderRegistry } from "../store/index.js";

export { listParked, type ParkedItem } from "./state/park.js";
export { readDeclaredDomains, renderDomainIndex } from "./produce/domains.js";

export { reorg } from "./reorg/reorg.js";
export { retireEntries, pruneEmptySections, removeEmptySection } from "./reorg/retire.js";
export { snapshotIfChanged, listVersions } from "../store/index.js";
export { readRetired, listRetired, planRetiredFiles, migrateRetiredFromVersions, liveText, renderRetiredIndexText, type RetiredMigration } from "../store/index.js";
export { withKbLock, kbLockFile } from "../store/index.js";
export { SPLIT_FAT } from "./tree/split-fat.js";

export { buildActivityIndex, pageActivity, readIncoming, readSweepCurrent, type SweepCurrent, scanEntryDomains, fsEntryResolver, listDomains, UNPLACED, type ActivityIndex } from "./state/activity.js";
export { oneLine } from "./produce/redact.js";
export { previewToFile, applyPlanFile, loadPlanFile, PlanRefusedError, type PlanFile, type PlanFlags } from "./rebuild/rebuild-plan-file.js";
export { loadRebuildEntries, listRebuildBackups, engineNamer } from "./rebuild/rebuild.js";

export { restoreAndRender } from "./rebuild/rebuild-recover.js";
export { enginePartitioner, fileSplitCache } from "./tree/llm-split.js";
export { ancestorJudgedFile } from "./sweep/sweep-ancestors.js";
export { buildFlatKb } from "./state/flat-fixture.js";

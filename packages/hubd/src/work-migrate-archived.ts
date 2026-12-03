/**
 * `hubd work-migrate-archived --data-dir <dir> [--dry-run]` (F6-11): turn the legacy `archived` stage into the archived flag.
 *
 * Owner-run, never at startup (the same shape as `kb-migrate-retired`). Takes the work-writer lock, so it refuses while a hub runs.
 * Copies the ledger to `<dataDir>/backups/work-migrate-archived-<stamp>/` first, then runs kb `migrateArchivedStages`: every legacy
 * line becomes `work.archived`, the stage stays the last one before archiving (`shipped` when none), the ledger is replaced
 * atomically and the affected items' files are rewritten. Idempotent: a second run finds nothing. Dry run reads only.
 * The read path already folds a legacy ledger to the same result, so a hub that was never migrated still shows flags, not stages.
 */
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { acquireWorkWriterLock } from "@wolfpack/engine";
import { migrateArchivedStages } from "@wolfpack/kb/client";
import { workLedgerFile } from "@wolfpack/kb/shared";
import { hubRoots } from "./layout.js";

export interface ArchivedMigration {
  migrated: string[];
  backup?: string;
}

export function workMigrateArchived(o: { dataDir: string; dryRun?: boolean; now?: () => Date }): ArchivedMigration {
  const roots = hubRoots(o.dataDir);
  let lock: { release(): void };
  try {
    lock = acquireWorkWriterLock(o.dataDir);
  } catch (e) {
    throw new Error(`cannot run: a hub (or another writer) holds ${o.dataDir}; stop hubd first (${e instanceof Error ? e.message : String(e)})`);
  }
  try {
    if (o.dryRun) return migrateArchivedStages(roots, { dryRun: true });
    const pending = migrateArchivedStages(roots, { dryRun: true }).migrated;
    if (pending.length === 0) return { migrated: migrateArchivedStages(roots).migrated }; // clean ledger: only repairs item files a crash left behind, no backup needed
    const ledger = workLedgerFile(roots);
    const stamp = (o.now?.() ?? new Date()).toISOString().replace(/[:.]/g, "-");
    const backup = join(o.dataDir, "backups", `work-migrate-archived-${stamp}`);
    if (existsSync(ledger)) {
      mkdirSync(backup, { recursive: true });
      copyFileSync(ledger, join(backup, "work-events.jsonl"));
    }
    return { ...migrateArchivedStages(roots), backup };
  } finally {
    lock.release();
  }
}

export function formatWorkMigrateArchived(r: ArchivedMigration, dryRun: boolean): string[] {
  return [
    `work-migrate-archived${dryRun ? " (dry run, nothing written)" : ""}: ${r.migrated.length} item${r.migrated.length === 1 ? "" : "s"} ${dryRun ? "would move" : "moved"} from the archived stage to the flag`,
    ...r.migrated.map((id) => `  ${id}`),
    "  the ledger is the source of truth: item files are re-derived from the ledger",
    ...(r.backup ? [`  ledger backed up to ${r.backup}`] : []),
  ];
}

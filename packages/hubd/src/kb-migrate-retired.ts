/**
 * `hubd kb-migrate-retired --data-dir <dir> [--dry-run]` (F8-8, ADR 0011): index the entries retired before retired/ existed.
 *
 * Owner-run, never at startup. Dry run reads only. A real run needs the hub STOPPED: it takes the KB writer lock (refuses with the
 * lock's message while a hub holds it), recovers an interrupted commit, then runs migrateRetiredFromVersions for every declared domain.
 * Idempotent. A snapshot whose anchor a live entry holds is skipped and listed.
 */
import { migrateRetiredFromVersions, type RetiredMigration } from "@wolfpack/kb/librarian";
import { readDomainRegistry } from "@wolfpack/kb/shared";
import { acquireKbWriterLock, recoverKbCommit } from "./kb-commits.js";
import { hubRoots } from "./layout.js";

export function kbMigrateRetired(o: { dataDir: string; dryRun?: boolean }): RetiredMigration[] {
  const roots = hubRoots(o.dataDir);
  const domains = Object.keys(readDomainRegistry(roots.kbBase));
  const run = () => domains.flatMap((d) => migrateRetiredFromVersions(roots, d, { dryRun: o.dryRun }));
  if (o.dryRun) return run();
  const lock = acquireKbWriterLock(o.dataDir); // throws while a hub is running
  try {
    recoverKbCommit(roots, o.dataDir);
    return run();
  } finally {
    lock.release();
  }
}

export function formatKbMigrateRetired(rows: RetiredMigration[], dryRun: boolean): string[] {
  const done = rows.filter((r) => !r.skipped);
  return [
    `kb-migrate-retired${dryRun ? " (dry run, nothing written)" : ""}: ${done.length} entr${done.length === 1 ? "y" : "ies"} ${dryRun ? "would be" : ""} indexed under retired/, ${rows.length - done.length} skipped`,
    ...rows.map((r) => `  ${r.skipped ? "skip" : "index"} ${r.entryId} [${r.domain}] from ${r.from}${r.skipped ? ` (${r.skipped})` : ""}`),
  ];
}

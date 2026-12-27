/** One-time move of the sub-agent records from subagents.json into child-threads.json (idempotent, crash-safe). */
import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import { fileChildStore } from "./child-store-file.js";
import { childThreadStore } from "./child-threads-store.js";

/**
 * Why "stored rows win" is safe: child ids are random (`<wolf>/sub-<uuid8>`), and the old file is renamed away after a
 * migration. So an older wolfd run after a rollback starts from an empty subagents.json and only ever adds new ids. The
 * only id that can exist in both files is the crash window (written, not yet renamed), where the stored row is the newer one.
 *
 * Merge by child id (rows already stored win), write once atomically, then rename subagents.json to `.migrated`
 * (`.migrated-<ts>` when that exists; never overwritten). A crash between the write and the rename is repaired by a rerun.
 */
export function migrateSubagents(den: string, onError?: (e: unknown) => void): void {
  const old = join(den, "wolfd", "subagents.json");
  if (!existsSync(old)) return;
  try {
    const legacy = fileChildStore(den).load(onError); // a corrupt file is moved aside here
    if (!existsSync(old)) return;
    const store = childThreadStore(den);
    const stored = store.load(onError);
    const have = new Set(stored.map((c) => c.id));
    const added = legacy.filter((c) => !have.has(c.id));
    if (added.length) store.save([...stored, ...added]);
    const done = `${old}.migrated`;
    renameSync(old, existsSync(done) ? `${done}-${Date.now()}` : done);
  } catch (e) {
    onError?.(e);
  }
}

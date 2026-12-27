/** The hub's Record archive (work-wolfpack-9UtZoUZ): bullets the auto-fold dropped, kept at `<opsRoot>/record-archive/<work-id>.md`, outside every synced, mirrored or exported root. */
import { dirname } from "node:path";
import { recordArchiveFile, type KbRoots } from "@wolfpack/kb-core";
import { HubError } from "../../server/errors.js";
import { createSyncFilePort } from "../../ports/sync-files.js";

const files = createSyncFilePort();

/** Append one fold: a `<!-- folded <iso> -->` line then exactly the dropped bullets. A failed write throws, so the caller aborts before committing. */
export function archiveFolded(roots: KbRoots, workId: string, dropped: string[], now: Date): void {
  if (!dropped.length) return;
  const file = recordArchiveFile(roots, workId);
  try {
    files.appendInDir(dirname(file), file, `<!-- folded ${now.toISOString()} -->\n${dropped.join("\n")}\n\n`);
  } catch (e) {
    throw new HubError("kb_unavailable", `could not archive the folded Record lines, nothing was written: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Remove the archive once the item has graduated (the entry holds the knowledge). Best effort. */
export function dropRecordArchive(roots: KbRoots, workId: string): void {
  try {
    files.unlink(recordArchiveFile(roots, workId));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") console.error(`hubd: could not remove the Record archive of ${workId}:`, e);
  }
}

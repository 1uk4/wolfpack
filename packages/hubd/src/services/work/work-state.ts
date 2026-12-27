/**
 * The folded work ledger for /v1/work item reads, cached by the ledger file's stat signature (mtime:size:inode).
 * A fold of a 6,000-event ledger costs ~10 ms of CPU; a burst of item reads used to pay it once per request.
 * Every ledger append changes the size, so a write is seen on the next read. The returned map is shared: READ-ONLY.
 */
import { foldWork, type WorkId, type WorkItem } from "@wolfpack/kb-core";
import { readWorkLedger } from "@wolfpack/kb-store/client";
import { workLedgerFile, type KbRoots } from "@wolfpack/kb-store/shared";
import { createSyncFilePort, type SyncFilePort } from "../../ports/sync-files.js";

const cache = new Map<string, { sig: string; state: ReadonlyMap<WorkId, Readonly<WorkItem>> }>();

const realFiles = createSyncFilePort();

export function cachedWorkState(roots: KbRoots, files: SyncFilePort = realFiles): ReadonlyMap<WorkId, Readonly<WorkItem>> {
  const file = workLedgerFile(roots);
  let sig: string | undefined;
  const st = files.stat(file);
  if (st) sig = `${st.mtimeMs}:${st.size}:${st.ino}`;
  else cache.delete(file);
  const hit = sig ? cache.get(file) : undefined;
  if (hit && hit.sig === sig) return hit.state;
  const state = foldWork(readWorkLedger(roots));
  if (sig) {
    if (cache.size > 16) cache.clear();
    cache.set(file, { sig, state });
  }
  return state;
}

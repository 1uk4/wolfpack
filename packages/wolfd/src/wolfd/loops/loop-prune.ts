/** Retention of loop threads (work-wolfpack-kb6NIjj): which closed run threads of one loop are beyond the newest `keep`. */
import type { SavedThread } from "../threads/threads.js";

export const DEFAULT_LOOP_THREADS_KEEP = 50;

/** Ids to remove: closed threads of `workId` that are not live, beyond the newest `keep` (by creation time; saved order breaks ties and orders rows without one). */
export function pruneLoopThreads(rows: SavedThread[], workId: string, keep: number, isLive: (id: string) => boolean): string[] {
  const mine = rows
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => r.kind === "loop" && r.workItemId === workId && r.closedReason && !r.ownerRepliedAt && !isLive(r.id))
    .sort((a, b) => (Date.parse(b.r.createdAt ?? "") || 0) - (Date.parse(a.r.createdAt ?? "") || 0) || b.i - a.i);
  return mine.slice(Math.max(0, keep)).map(({ r }) => r.id);
}

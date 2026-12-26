/**
 * Wolf side of `observations.flush` (F7-8). The wolf's pool (`.memory/pool/observations.jsonl`) holds observations tagged with the work item that
 * was bound when they were seen. A flush pushes those tagged for one item to the hub (`POST /v1/work/:id/observations`, through the SDK) so the
 * graduation job can read them there. The pool is left as it is: the wolf's own consolidation still decides what to do with each line, and the
 * hub skips an id it already holds, so a repeated flush is harmless.
 */
import { hub as hubPort } from "../adapters/hub.js";
import type { HubTarget as HubEventsTarget } from "../ports/hub.js";
import { memory } from "../adapters/memory.js";
const { observationIds, readPool } = memory();

export async function flushWorkObservations(o: {
  den: string;
  workId: string;
  wolf: string;
  target: HubEventsTarget;
}): Promise<{ pushed: number; pending: number }> {
  const pool = await readPool(o.den);
  const ids = observationIds(pool);
  const mine = pool.flatMap((p, i) =>
    p.work === o.workId ? [{ id: ids[i]!, content: p.content, timestamp: p.timestamp, work: o.workId, ...(p.feature ? { feature: p.feature } : {}) }] : [],
  );
  if (!mine.length) return { pushed: 0, pending: 0 };
  await hubPort().postObservations(o.target, o.workId, o.wolf, mine);
  return { pushed: mine.length, pending: 0 };
}

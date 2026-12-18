/**
 * Wolf side of `observations.flush` (F7-8). The wolf's pool (`.memory/pool/observations.jsonl`) holds observations tagged with the work item that
 * was bound when they were seen. A flush pushes those tagged for one item to the hub (`POST /v1/work/:id/observations`, through the SDK) so the
 * graduation job can read them there. The pool is left as it is: the wolf's own consolidation still decides what to do with each line, and the
 * hub skips an id it already holds, so a repeated flush is harmless.
 */
import { createV1Client } from "@wolfpack/client";
import { observationIds } from "@wolfpack/memory";
import { WORK_OBSERVATIONS_POST_MAX } from "@wolfpack/protocol";
import { readPool } from "@wolfpack/memory/consolidation";
import type { HubEventsTarget } from "./hub-approvals.js";

export async function flushWorkObservations(o: { den: string; workId: string; wolf: string; target: HubEventsTarget }): Promise<{ pushed: number; pending: number }> {
  const pool = await readPool(o.den);
  const ids = observationIds(pool);
  const mine = pool.flatMap((p, i) => (p.work === o.workId ? [{ id: ids[i]!, content: p.content, timestamp: p.timestamp, work: o.workId, ...(p.feature ? { feature: p.feature } : {}) }] : []));
  if (!mine.length) return { pushed: 0, pending: 0 };
  const client = createV1Client({ baseUrl: o.target.url.replace(/\/$/, ""), token: o.target.token, client: "wolfd/1.0.0" });
  for (let i = 0; i < mine.length; i += WORK_OBSERVATIONS_POST_MAX) {
    const chunk = mine.slice(i, i + WORK_OBSERVATIONS_POST_MAX);
    const left = mine.length - i - chunk.length;
    await client.work.postObservations({ path: { id: o.workId }, query: { wolf: o.wolf }, body: { observations: chunk, pending: left } });
  }
  return { pushed: mine.length, pending: 0 };
}

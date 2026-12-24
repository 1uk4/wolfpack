// Loops' API: GET /v1/loops and GET /v1/work/:id/loop/runs. Mock data for now; the real fetch replaces the bodies here and nothing else.
import { fixtureLoops, fixtureRuns } from "../__fixtures__/loops";
import type { LoopItem, Run } from "../model";

export async function listLoops(now: number = Date.now()): Promise<LoopItem[]> {
  return fixtureLoops(now);
}

/** Newest first. */
export async function listRuns(loopId: string, limit = 5, now: number = Date.now()): Promise<Run[]> {
  return fixtureRuns(loopId, now, limit);
}

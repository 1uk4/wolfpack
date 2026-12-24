// Loops' API: GET /v1/loops and GET /v1/work/:id/loop/runs. Mock data for now; the real fetch replaces the bodies here and nothing else.
import { fixtureLoops, fixtureRuns } from "../__fixtures__/loops";
import type { LoopItem, Run } from "../model";
import { applyStore, storedPrompt } from "./loops-store";

export { createLoop, runNow, saveLoop, setEnabled, type LoopItemMeta, type LoopWrite, type NewLoop } from "./loops-store";

export async function listLoops(now: number = Date.now()): Promise<LoopItem[]> {
  return applyStore(fixtureLoops(now));
}

/** Newest first. */
export async function listRuns(loopId: string, limit = 5, now: number = Date.now()): Promise<Run[]> {
  return fixtureRuns(loopId, now, limit);
}

const PROMPTS: Record<string, string> = {
  "l-jobs":
    "Open LinkedIn, Wellfound and two other job boards from the saved searches. Compare with the last run, keep only new matches that fit the criteria, and write a short digest. Do not apply to anything.",
  "l-inbox":
    "Go through the unread inbox. File newsletters and receipts, flag anything needing a reply today, and draft short replies for routine requests. Never send. Finish with a one-line summary: counts filed, flagged, drafted.",
  "l-db":
    "Run the integrity and slow-query checks on the production replica. Report table bloat above 20%, queries slower than 2s, and replication lag. Read-only.",
  "l-users": "Count signups since the last report, group by source, and flag accounts with suspicious patterns. Post a short summary.",
  "l-deps":
    "Audit dependencies across the monorepo. List outdated packages, flag security advisories by severity, and propose a single upgrade batch. Do not modify lockfiles.",
};

/** The loop's prompt: the work item's text. Mock until it reads the real item. */
export async function getLoopDetail(id: string): Promise<{ prompt: string }> {
  return { prompt: storedPrompt(id) ?? PROMPTS[id] ?? "Do the recurring task described in this work item." };
}
export { draftLoop, wizardOptions, type DraftRequest, type LoopDraft } from "./loops-draft";

/**
 * stage-sync — a feature follows its tasks into build.
 *
 * Once work on a task is under way (it moves to in_build, or it is bound and
 * noted), its ancestors that are still before build move to in_build too.
 * Never moves anything backwards and leaves holding containers (the Inbox) alone.
 */
import { followsIntoActiveStage, type WorkItem } from "@wolfpack/kb/client";

/** The slice of the Work API that stage sync needs. */
export interface StageSyncClient {
  get(id: string): Promise<WorkItem>;
  stage(id: string, to: string): Promise<WorkItem>;
}

/**
 * Move the task's ancestors to the active-phase stage when they are still before it.
 * Returns the ancestors it moved. Best effort: a failure stops the walk.
 */
export async function syncFeatureStage(client: StageSyncClient, task: WorkItem): Promise<WorkItem[]> {
  const moved: WorkItem[] = [];
  let parentId = task.partOf as string | null | undefined;
  while (parentId) {
    let parent: WorkItem;
    try {
      parent = await client.get(parentId);
    } catch {
      break;
    }
    // The one predicate (kb followsIntoActiveStage, roles and phases): before the active phase, not a holding container.
    const to = followsIntoActiveStage(parent);
    if (to) {
      try {
        moved.push(await client.stage(parent.id as string, to));
      } catch {
        break;
      }
    }
    parentId = (parent.partOf as string | null | undefined) ?? null;
  }
  return moved;
}

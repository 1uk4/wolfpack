/** When a turn or a spawn waits for the hub: for the workspace instructions and the pack skills (`beforeSubmit`, `beforeSpawn`). */
import type { InstructionsChanged, WorkspaceInstructions } from "./workspace-instructions.js";
import type { PackSkills } from "./pack-skills.js";

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T | undefined> => Promise.race([p, new Promise<undefined>((r) => setTimeout(r, ms))]);

/** Fetches both once (a short wait), then returns the turn and spawn gates and the event stream's handlers. */
export async function startHubRefresh(o: {
  wi: WorkspaceInstructions | undefined;
  packSkills: PackSkills | undefined;
  wsId: string;
  hasHub: boolean;
  log: (line: string) => void;
}) {
  const { wi, packSkills, wsId, log } = o;
  const failed = (e: unknown) => log(`warn: hub refresh failed: ${e instanceof Error ? e.message : String(e)}`);
  await withTimeout(Promise.all([wi?.refresh(wsId), packSkills?.refresh()]), 3000);
  const startedFresh = wi?.snapshot(wsId).source === "hub";
  let lastRefresh = Date.now();
  let lastRefreshed: Promise<unknown> = Promise.resolve();
  /** How often the hub has spoken, and its count when a turn's wait got nothing: no more waiting until it rises. */
  let heard = 0;
  let resynced = false;
  let gaveUpAt = -1;
  /** When the event stream last showed life; 0 since it dropped, unset before it ever did. */
  let aliveAt: number | undefined;
  // Wall clock, so a sleep counts as silence. Over twice the hub's 20 s keepalive: more is a sleep or a half-open stream.
  const eventsTrusted = () => Date.now() - (aliveAt ?? 0) < 45_000;
  const isDirty = () => wi?.isDirty(wsId) || packSkills?.isDirty();
  /** Starts a refresh when a hub event marked something dirty or the last one is over a minute old (a missed event). */
  const refreshIfDue = () => {
    if (!isDirty() && !(o.hasHub && Date.now() - lastRefresh > 60_000)) return;
    lastRefresh = Date.now();
    lastRefreshed = Promise.all([wi?.refresh(wsId), packSkills?.refresh()]).catch(failed);
  };
  return {
    /** A turn waits for an announced change, or for any refresh that is out when one may have gone unheard. */
    async forTurn(): Promise<void> {
      refreshIfDue();
      if (gaveUpAt === heard || (!isDirty() && eventsTrusted())) return;
      const at = heard;
      const done = await withTimeout(
        lastRefreshed.then(() => true),
        2000,
      );
      if (!done || isDirty()) gaveUpAt = at;
    },
    /** A sub-agent keeps its instructions for its whole run, so a spawn waits for any refresh that is out. */
    async forSpawn(): Promise<void> {
      refreshIfDue();
      await withTimeout(lastRefreshed, 1500);
    },
    onInstructionsChanged(ev: InstructionsChanged): void {
      if (ev.workspace !== wsId) return;
      heard++;
      wi?.onChanged(ev);
    },
    onPackSkillsChanged(): void {
      heard++;
      packSkills?.onChanged();
    },
    onResync(): void {
      // The first connection's resync repeats what startup just fetched: refresh, but no turn waits for it.
      if (startedFresh && !resynced) gaveUpAt = heard;
      resynced = true;
      wi?.onChanged({ workspace: wsId, name: "instructions", revision: 0, deleted: false });
      wi?.refresh(wsId).catch(failed);
    },
    onAlive(alive: boolean): void {
      // Back after a silence counts as the hub speaking: a change may be waited for again.
      if (alive && aliveAt !== undefined && !eventsTrusted()) heard++;
      aliveAt = alive ? Date.now() : 0;
    },
  };
}

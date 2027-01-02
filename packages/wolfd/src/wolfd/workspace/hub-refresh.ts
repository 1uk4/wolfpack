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
  const ids = new Set([wsId]);
  const refreshAll = async () => (await Promise.all([...ids].map((id) => wi?.refresh(id))))[0];
  const failed = (e: unknown) => log(`warn: hub refresh failed: ${e instanceof Error ? e.message : String(e)}`);
  await withTimeout(Promise.all([wi?.refresh(wsId), packSkills?.refresh()]), 3000);
  const startedFresh = wi?.snapshot(wsId).source === "hub";
  let lastRefresh = Date.now();
  /** Resolves to whether the hub answered. */
  let lastRefreshed = Promise.resolve(false);
  /** When the oldest fetch still out began: a refresh that joins it is as slow as it is. */
  let outSince: number | undefined;
  /** How often the hub has spoken: an announced change, or its return after a silence. */
  let heard = 0;
  let resynced = false;
  /** `heard` at the first connection's resync, which repeats what startup fetched: not waited for while events are trusted. */
  let startupAt = -1;
  /** The last turn's wait that got nothing: `heard` as it began, and whether events were trusted then. */
  let gaveUp: { at: number; trusted: boolean } | undefined;
  /** When the event stream last showed life; 0 since it dropped, unset before it ever did. */
  let aliveAt: number | undefined;
  // Wall clock, so a sleep counts as silence. Over twice the hub's 20 s keepalive: more is a sleep or a half-open stream.
  // Either direction: a clock set back must not keep a dead stream trusted.
  const eventsTrusted = () => Math.abs(Date.now() - (aliveAt ?? 0)) < 45_000;
  /** No more waiting until the hub speaks. A wait given up while events were trusted does not outlive that trust. */
  const stuck = (trusted: boolean) => gaveUp?.at === heard && (trusted || !gaveUp.trusted);
  const isDirty = () => [...ids].some((id) => wi?.isDirty(id)) || packSkills?.isDirty();
  /** Starts a refresh on an announced change, and when one may have been missed: events not trusted, or the last one over a minute old. */
  const refreshIfDue = () => {
    if (!isDirty() && !(o.hasHub && (!eventsTrusted() || Date.now() - lastRefresh > 60_000))) return;
    lastRefresh = Date.now();
    const before = wi?.snapshot(wsId);
    const began = (outSince ??= performance.now());
    const refresh: Promise<boolean> = Promise.all([refreshAll(), packSkills?.refresh()])
      .then(([state]) => {
        const answered = state?.source === "hub" && state !== before;
        // Back within a turn's wait, so waiting pays again, even with the event stream still down.
        if (answered && performance.now() - began < 2000) gaveUp = undefined;
        return answered;
      })
      .catch((e: unknown) => (failed(e), false))
      .finally(() => {
        if (refresh === lastRefreshed) outSince = undefined;
      });
    lastRefreshed = refresh;
  };
  const firstFetch = new Map<string, Promise<unknown>>();
  return {
    ids: (): string[] => [...ids],
    keep(used: readonly (string | undefined)[]): void {
      for (const id of ids) if (id !== wsId && !used.includes(id)) ids.delete(id);
    },
    async watch(id: string): Promise<void> {
      if (!wi) return;
      if (!ids.has(id)) {
        ids.add(id);
        firstFetch.set(id, wi.refresh(id).catch(failed));
      }
      await withTimeout(firstFetch.get(id) ?? Promise.resolve(), 2000);
    },
    /** A turn waits for an announced change, or for any refresh that is out when one may have gone unheard. */
    async forTurn(): Promise<void> {
      refreshIfDue();
      const trusted = eventsTrusted();
      if (trusted && (!isDirty() || startupAt === heard)) return;
      if (stuck(trusted)) return;
      const at = heard;
      const start = performance.now();
      const answered = await withTimeout(lastRefreshed, 2000);
      // A failure that took most of the wait would cost the next message the same.
      if (answered === undefined || isDirty() || (!answered && performance.now() - start > 1000)) gaveUp = { at, trusted };
    },
    /** A sub-agent keeps its instructions for its whole run, so a spawn waits for any refresh that is out. */
    async forSpawn(): Promise<void> {
      refreshIfDue();
      // With the stream down every spawn would pay for the same silent hub again.
      if (!eventsTrusted() && stuck(false)) return;
      await withTimeout(lastRefreshed, 1500);
    },
    onInstructionsChanged(ev: InstructionsChanged): void {
      if (!ids.has(ev.workspace)) return;
      heard++;
      wi?.onChanged(ev);
    },
    onPackSkillsChanged(): void {
      heard++;
      packSkills?.onChanged();
    },
    onResync(): void {
      if (startedFresh && !resynced) startupAt = heard;
      resynced = true;
      for (const id of ids) wi?.onChanged({ workspace: id, name: "instructions", revision: 0, deleted: false });
      refreshAll().catch(failed);
    },
    onAlive(alive: boolean): void {
      // Back after a silence counts as the hub speaking: a change may be waited for again.
      if (alive && aliveAt !== undefined && !eventsTrusted()) heard++;
      aliveAt = alive ? Date.now() : 0;
    },
  };
}

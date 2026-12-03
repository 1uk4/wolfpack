/**
 * Work observations store (F7-8). One JSON file per item under `<dataDir>/work-observations/<id>.json`: the tagged observations the
 * assignee wolf pushed, capped per item (oldest dropped), plus the wolf's last reported pending count. The graduation job reads it.
 * Not the ledger: observations are working material, not history, and a graduated item's file is removed.
 */
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "@wolfpack/memory";
import { WORK_OBSERVATIONS_CAP_DEFAULT, type PostWorkObservationsResponse, type WorkObservation } from "@wolfpack/protocol";

interface Stored {
  v: 1;
  observations: WorkObservation[];
  pending: number | null;
}

export interface WorkObservationStore {
  add(itemId: string, incoming: WorkObservation[], pending?: number): Promise<PostWorkObservationsResponse>;
  read(itemId: string): Promise<{ observations: WorkObservation[]; pending: number | null }>;
  clear(itemId: string): Promise<void>;
}

export function createWorkObservationStore(o: { dir: string; cap?: number }): WorkObservationStore {
  const cap = Math.max(1, o.cap ?? WORK_OBSERVATIONS_CAP_DEFAULT);
  const file = (id: string) => join(o.dir, `${id}.json`); // the id is checked by the caller (WORK_ID) before it gets here
  const chains = new Map<string, Promise<unknown>>();
  /** One writer per item at a time. */
  const serial = <T>(id: string, fn: () => Promise<T>): Promise<T> => {
    const run = (chains.get(id) ?? Promise.resolve()).then(fn, fn);
    chains.set(id, run.catch(() => undefined));
    return run;
  };
  async function load(id: string): Promise<Stored> {
    try {
      const j = JSON.parse(await readFile(file(id), "utf8")) as Partial<Stored>;
      return { v: 1, observations: Array.isArray(j.observations) ? j.observations : [], pending: typeof j.pending === "number" ? j.pending : null };
    } catch {
      return { v: 1, observations: [], pending: null };
    }
  }
  return {
    add: (id, incoming, pending) =>
      serial(id, async () => {
        const cur = await load(id);
        const seen = new Set(cur.observations.map((x) => x.id));
        let duplicates = 0;
        const fresh: WorkObservation[] = [];
        for (const ob of incoming) {
          if (seen.has(ob.id)) duplicates++;
          else (seen.add(ob.id), fresh.push(ob));
        }
        const all = [...cur.observations, ...fresh];
        const dropped = Math.max(0, all.length - cap);
        const next: Stored = { v: 1, observations: all.slice(dropped), pending: pending ?? cur.pending };
        await mkdir(o.dir, { recursive: true });
        await writeFileAtomic(file(id), JSON.stringify(next));
        return { accepted: fresh.length, duplicates, dropped, stored: next.observations.length };
      }),
    read: async (id) => {
      const s = await serial(id, () => load(id));
      return { observations: s.observations, pending: s.pending };
    },
    clear: (id) => serial(id, () => rm(file(id), { force: true })),
  };
}

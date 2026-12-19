/**
 * Work observations store (F7-8). One JSON file per item under `<dataDir>/work-observations/<id>.json`: the tagged observations the
 * assignee wolf pushed, capped per item (oldest dropped), plus the wolf's last reported pending count. The graduation job reads it.
 * Not the ledger: observations are working material, not history, and a graduated item's file is removed.
 */
import { join } from "node:path";
import { createFileOpsPort, type FileOpsPort } from "../../ports/file-ops.js";
import { createTextFilePort, type TextFilePort } from "../../ports/text-file.js";
import { HubError } from "../../server/errors.js";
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

/** Total cap: how many items may hold a pool at once. A pool lives until its item graduates, so this bounds the directory (about cap x items files). */
export const WORK_OBSERVATIONS_MAX_ITEMS_DEFAULT = 500;

export function createWorkObservationStore(o: { dir: string; cap?: number; maxItems?: number }, deps: { files?: TextFilePort; ops?: FileOpsPort } = {}): WorkObservationStore {
  const files = deps.files ?? createTextFilePort();
  const ops = deps.ops ?? createFileOpsPort();
  const cap = Math.max(1, o.cap ?? WORK_OBSERVATIONS_CAP_DEFAULT);
  const maxItems = Math.max(1, o.maxItems ?? WORK_OBSERVATIONS_MAX_ITEMS_DEFAULT);
  const file = (id: string) => join(o.dir, `${id}.json`); // the id is checked by the caller (WORK_ID) before it gets here
  const chains = new Map<string, Promise<unknown>>();
  /** One writer per item at a time. */
  const serial = <T>(id: string, fn: () => Promise<T>): Promise<T> => {
    const run = (chains.get(id) ?? Promise.resolve()).then(fn, fn);
    chains.set(id, run.catch(() => undefined));
    return run;
  };
  async function load(id: string): Promise<Stored> {
    const text = await files.read(file(id)); // an unreadable pool is an error, not an empty pool
    if (text === undefined) return { v: 1, observations: [], pending: null };
    try {
      const j = JSON.parse(text) as Partial<Stored>;
      return { v: 1, observations: Array.isArray(j.observations) ? j.observations : [], pending: typeof j.pending === "number" ? j.pending : null };
    } catch (e) {
      // Damaged JSON: keep the bytes aside for the owner and start an empty pool, loudly.
      const aside = `${file(id)}.corrupt-${Date.now()}`;
      await ops.rename(file(id), aside).catch(() => undefined);
      console.error(`hubd: work observations for ${id} are not valid JSON (${(e as Error).message}); moved to ${aside}`);
      return { v: 1, observations: [], pending: null };
    }
  }
  return {
    add: (id, incoming, pending) =>
      serial(id, async () => {
        const cur = await load(id);
        if (cur.observations.length === 0) {
          const pools = (await files.list(o.dir)).filter((n) => n.endsWith(".json") && n !== `${id}.json`);
          if (pools.length >= maxItems) throw new HubError("too_large", `the hub already holds observation pools for ${pools.length} items (the cap); graduate or archive some before pushing more`);
        }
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
        await files.ensureDir(o.dir);
        await files.writeAtomic(file(id), JSON.stringify(next));
        return { accepted: fresh.length, duplicates, dropped, stored: next.observations.length };
      }),
    read: async (id) => {
      const s = await serial(id, () => load(id));
      return { observations: s.observations, pending: s.pending };
    },
    clear: (id) => serial(id, () => ops.remove(file(id))),
  };
}

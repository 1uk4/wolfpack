/**
 * Console graph node positions (work-wolfpack-xvPaHx5): GET/PUT /v1/graph/positions. One map per hub at <dataDir>/graph-positions.json,
 * written atomically, async I/O only. Kept in memory after the first read; a PUT merges by node id, so ids it does not mention survive.
 * No count cap in the store: the request schema bounds a batch. Writes run one at a time.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "@wolfpack/memory";
import { HubError } from "../../server/errors.js";

export type GraphPositions = Record<string, { x: number; y: number }>;

export interface GraphPositionsStore {
  get(): Promise<GraphPositions>;
  /** Merge a batch; resolves with the total number of stored positions. */
  merge(batch: GraphPositions): Promise<number>;
}

export function createGraphPositionsStore(dataDir: string): GraphPositionsStore {
  const file = join(dataDir, "graph-positions.json");
  let cache: GraphPositions | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  // Only a missing file reads as empty. A read or parse error throws (and is not cached), so a PUT never overwrites a file we could not read.
  const load = async (): Promise<GraphPositions> => {
    if (cache) return cache;
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return (cache = {});
      throw new HubError("positions_unreadable", `graph positions file unreadable: ${(e as Error).message}`);
    }
    try {
      return (cache = JSON.parse(text) as GraphPositions);
    } catch (e) {
      throw new HubError("positions_unreadable", `graph positions file is not valid JSON: ${(e as Error).message}`);
    }
  };
  return {
    get: async () => ({ ...(await load()) }),
    merge(batch) {
      const run = async (): Promise<number> => {
        const stored = await load();
        const next = { ...stored, ...batch }; // get() keeps seeing `stored` until the write lands
        await writeFileAtomic(file, JSON.stringify(next));
        cache = next;
        return Object.keys(next).length;
      };
      const p = queue.then(run, run);
      queue = p.catch(() => undefined);
      return p;
    },
  };
}

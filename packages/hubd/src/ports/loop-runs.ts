/** Run history of loops: `<dataDir>/loops/<workId>.runs.json`, the last 60 runs of one loop, newest first. Written atomically; each loop's file is read once and then served from memory (this hub is its only writer).
 * A run's `model`/`fallbackFrom` live beside it in `<workId>.run-models.json`, by runId: an older hub validates runs.json strictly, reads a file it cannot as
 * empty and overwrites it, so that file keeps the old shape. Losing the label file loses the labels only. A later run field needs the same treatment. */
import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "@wolfpack/memory";
import { LoopRunSchema, type LoopRun } from "@wolfpack/protocol";

const LOOP_RUNS_KEEP = 60;
const RunModelsSchema = LoopRunSchema.pick({ model: true, fallbackFrom: true }).strip();

export interface LoopRunStore {
  /** Newest first. */
  list(workId: string, limit?: number): LoopRun[];
  /** The run still running or waiting, if any. */
  current(workId: string): LoopRun | undefined;
  /** Insert a run, or replace the one with the same runId. */
  put(workId: string, run: LoopRun): Promise<void>;
  /** Finished runs (ok, failed, skipped) that ended within the last 7 days of `now`, counted by status. */
  recent7d(workId: string, now: number): { ok: number; failed: number; skipped: number };
}

export function createLoopRunStore(dir: string): LoopRunStore {
  const file = (id: string) => join(dir, `${id.replace(/[^A-Za-z0-9._-]/g, "_")}.runs.json`);
  const modelsFile = (id: string) => file(id).replace(/\.runs\.json$/, ".run-models.json");
  const cache = new Map<string, LoopRun[]>();
  const chains = new Map<string, Promise<void>>();
  const read = (id: string): LoopRun[] => {
    const hit = cache.get(id);
    if (hit) return hit;
    const runs = load(id);
    cache.set(id, runs);
    return runs;
  };
  const readJson = (path: string): unknown => {
    try {
      return JSON.parse(readFileSync(path, "utf8"));
    } catch {
      return undefined; // missing or unreadable reads as empty
    }
  };
  // Entry by entry, unknown fields dropped: one run this version cannot read must not blank the history that the next put rewrites.
  const load = (id: string): LoopRun[] => {
    const rows = readJson(file(id));
    if (!Array.isArray(rows)) return [];
    const models = new Map(Object.entries(readJson(modelsFile(id)) ?? {}));
    return rows.flatMap((row) => {
      const run = LoopRunSchema.strip().safeParse(row);
      if (!run.success) return [];
      const label = RunModelsSchema.safeParse(models.get(run.data.runId));
      return [{ ...run.data, ...(label.success ? label.data : {}) }];
    });
  };
  return {
    list: (id, limit = LOOP_RUNS_KEEP) => read(id).slice(0, limit),
    current: (id) => read(id).find((r) => r.status === "running" || r.status === "waiting"),
    async put(id, run) {
      const runs = [...read(id)];
      const at = runs.findIndex((r) => r.runId === run.runId);
      if (at >= 0) runs[at] = run;
      else runs.unshift(run);
      const kept = runs.slice(0, LOOP_RUNS_KEEP);
      cache.set(id, kept);
      // Writes of one file are chained, and each writes the cache as it is then: renames can't land out of order, the last file is the latest state.
      const prev = chains.get(id) ?? Promise.resolve();
      const write = prev
        .catch(() => undefined)
        .then(async () => {
          await mkdir(dir, { recursive: true });
          const latest = cache.get(id)!;
          const bare = latest.map(({ model: _model, fallbackFrom: _fallbackFrom, ...rest }) => rest);
          const models = latest.flatMap(({ runId, model, fallbackFrom }) => (model || fallbackFrom ? [[runId, { model, fallbackFrom }]] : []));
          // Labels first: a crash in between leaves an unused label, not a run without its model.
          await writeFileAtomic(modelsFile(id), JSON.stringify(Object.fromEntries(models)));
          await writeFileAtomic(file(id), JSON.stringify(bare));
        });
      chains.set(id, write);
      await write;
    },
    recent7d(id, now) {
      const out = { ok: 0, failed: 0, skipped: 0 };
      for (const r of read(id))
        if ((r.status === "ok" || r.status === "failed" || r.status === "skipped") && r.endedAt && now - Date.parse(r.endedAt) <= 7 * 86_400_000)
          out[r.status]++;
      return out;
    },
  };
}

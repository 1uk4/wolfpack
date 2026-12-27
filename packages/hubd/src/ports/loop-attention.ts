/** Needs-you entries raised by loop runs (work-wolfpack-kb6NIjj): `<dataDir>/loops/attention.json`, at most one per loop. Written atomically, served from memory (this hub is the only writer). */
import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "@wolfpack/memory";

interface LoopAttention {
  workId: string;
  runId: string;
  raisedAt: string;
  text: string;
}

export interface LoopAttentionStore {
  list(): LoopAttention[];
  /** Replaces the loop's entry. */
  raise(workId: string, a: { runId: string; text: string; at: string }): Promise<void>;
  /** True when there was an entry. */
  clear(workId: string): Promise<boolean>;
}

export function createLoopAttentionStore(dir: string): LoopAttentionStore {
  const file = join(dir, "attention.json");
  let rows: LoopAttention[] = (() => {
    try {
      const v = JSON.parse(readFileSync(file, "utf8")) as unknown;
      return Array.isArray(v)
        ? v.filter(
            (r): r is LoopAttention =>
              !!r && typeof r.workId === "string" && typeof r.runId === "string" && typeof r.raisedAt === "string" && typeof r.text === "string",
          )
        : [];
    } catch {
      return [];
    }
  })();
  let chain: Promise<unknown> = Promise.resolve();
  /** One step at a time: `step` computes the next rows from the current ones, they are saved, then assigned. */
  const serial = <T>(step: (cur: LoopAttention[]) => { next: LoopAttention[]; result: T } | undefined): Promise<T | undefined> => {
    const w = chain
      .catch(() => undefined)
      .then(async () => {
        const out = step(rows);
        if (!out) return undefined;
        await mkdir(dir, { recursive: true });
        await writeFileAtomic(file, JSON.stringify(out.next));
        rows = out.next;
        return out.result;
      });
    chain = w;
    return w;
  };
  return {
    list: () => rows,
    async raise(workId, a) {
      await serial((cur) => ({ next: [...cur.filter((r) => r.workId !== workId), { workId, runId: a.runId, raisedAt: a.at, text: a.text }], result: true }));
    },
    async clear(workId) {
      return (
        (await serial((cur) => (cur.some((r) => r.workId === workId) ? { next: cur.filter((r) => r.workId !== workId), result: true } : undefined))) === true
      );
    },
  };
}

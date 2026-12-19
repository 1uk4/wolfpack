/** Lane directory walk for the curation plan: `<laneRoot>/<wolf>/<file>.md` (work-wolfpack-Xh0dUUm). Ordering and slicing stay with the caller. */
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

export interface LaneFile {
  wolf: string;
  file: string;
  bytes: number;
  mtimeMs: number;
}

export interface LaneFilesPort {
  /** Every regular `.md` file one level below a wolf directory; wolf dirs starting with `_` or `.` are skipped; unreadable dirs count as empty. */
  list(laneRoot: string): Promise<LaneFile[]>;
}

export function createLaneFilesPort(): LaneFilesPort {
  return {
    async list(laneRoot) {
      const items: LaneFile[] = [];
      for (const wolf of await readdir(laneRoot).catch(() => [] as string[])) {
        if (wolf.startsWith("_") || wolf.startsWith(".")) continue;
        for (const f of await readdir(join(laneRoot, wolf)).catch(() => [] as string[])) {
          if (!f.endsWith(".md")) continue;
          const st = await stat(join(laneRoot, wolf, f)).catch(() => undefined);
          if (st?.isFile()) items.push({ wolf, file: f, bytes: st.size, mtimeMs: st.mtimeMs });
        }
      }
      return items;
    },
  };
}

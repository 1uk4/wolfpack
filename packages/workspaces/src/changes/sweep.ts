import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { encodeSegment } from "./snapshots.js";

/** Startup sweep: removes <den>/changes/<encoded thread id> directories whose thread is not live. Returns the removed thread ids. */
export async function sweepChangeSnapshots(denDir: string, liveThreadIds: Iterable<string>): Promise<string[]> {
  const live = new Set([...liveThreadIds].map(encodeSegment));
  const dir = join(denDir, "changes");
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const gone = names.filter((n) => !live.has(n));
  await Promise.all(gone.map((n) => rm(join(dir, n), { recursive: true, force: true })));
  return gone.map((n) => {
    try {
      return decodeURIComponent(n);
    } catch {
      return n;
    }
  });
}

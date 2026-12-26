/** Pure logic of kb-revisions: data in, data out (no fs, no clock, no logging). */
import { KB_SYNC_PATH } from "@wolfpack/protocol";

const KB_REV_DAY_MS = 86_400_000;

/**
 * Which rows to drop from the head of the log: a prefix only. A row is dropped when more than `maxChanges` rows remain
 * and its ts is older than `days` days before `now`. Returns the drop count and the new floor (undefined when nothing is dropped).
 */
export function planPrune(
  rows: readonly { rev: number; ts: number }[],
  limits: { days: number; maxChanges: number },
  now: number,
): { drop: number; floor: number | undefined } {
  const cutoff = now - limits.days * KB_REV_DAY_MS;
  let drop = 0;
  while (drop < rows.length && rows.length - drop > limits.maxChanges && rows[drop].ts < cutoff) drop++;
  return { drop, floor: drop === 0 ? undefined : rows[drop - 1].rev };
}

/** The manifest response: files sorted by path. */
export function buildManifest(domain: string, epoch: string, revision: number, floor: number, files: ReadonlyMap<string, string>) {
  return { domain, epoch, revision, floor, files: Object.fromEntries([...files].sort(([a], [b]) => (a < b ? -1 : 1))) };
}

/**
 * Compare the hub's files with a worker's manifest. `want`: hub paths the worker lacks or holds with another hash (sorted);
 * `deletes`: synced paths the worker holds that the hub does not (sorted).
 */
export function diffManifests(hub: ReadonlyMap<string, string>, theirs: Readonly<Record<string, string>>): { want: string[]; deletes: { path: string }[] } {
  const want = [...hub]
    .filter(([p, h]) => theirs[p] !== h)
    .map(([p]) => p)
    .sort();
  const deletes = Object.keys(theirs)
    .filter((p) => KB_SYNC_PATH.test(p) && !hub.has(p))
    .sort()
    .map((path) => ({ path }));
  return { want, deletes };
}

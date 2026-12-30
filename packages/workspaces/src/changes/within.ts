import { realpathSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

function realNearest(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    const parent = dirname(p);
    return parent === p ? p : join(realNearest(parent), basename(p));
  }
}

const statOrUndefined = (p: string) => {
  try {
    return statSync(p, { bigint: true });
  } catch {
    return undefined;
  }
};

/** Folders are matched by device and inode, as a case-insensitive disk has many spellings of one; a missing one by name. */
export function isWithin(folder: string, path: string): boolean {
  const real = realNearest(folder);
  const wanted = statOrUndefined(real);
  for (let p = realNearest(path); ; p = dirname(p)) {
    const s = statOrUndefined(p);
    if (s ? s.dev === wanted?.dev && s.ino === wanted.ino : p.toLowerCase() === real.toLowerCase()) return true;
    if (dirname(p) === p) return false;
  }
}

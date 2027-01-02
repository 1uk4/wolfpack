/** Private inputs and recorded outputs must never land in the repo or the den. */
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = realpathSync.native(fileURLToPath(new URL("../../../../", import.meta.url)));

const real = (p: string): string => (existsSync(p) ? realpathSync.native(p) : join(real(dirname(p)), basename(p)));

const within = (path: string, dir: string): boolean => path === dir || path.startsWith(dir + sep);

export function outsideRepo(file: string, wolfHome: string): string {
  const path = real(resolve(file));
  if (within(path, repoRoot)) throw new Error(`refusing to write inside the repo: ${file}`);
  if (within(path, real(resolve(wolfHome, "den")))) throw new Error(`refusing to write inside the wolf's den: ${file}`);
  return path;
}

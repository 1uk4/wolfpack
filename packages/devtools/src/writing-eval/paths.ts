/** Private inputs and recorded outputs must never land in the repo. */
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = realpathSync(fileURLToPath(new URL("../../../../", import.meta.url)));

const real = (p: string): string => (existsSync(p) ? realpathSync(p) : join(real(dirname(p)), basename(p)));

export function outsideRepo(file: string): string {
  const path = real(resolve(file));
  if (path === repoRoot || path.startsWith(repoRoot + sep)) throw new Error(`refusing to write inside the repo: ${file}`);
  return path;
}

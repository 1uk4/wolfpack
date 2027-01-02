import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { StoreError, writeAtomic, type ConnectionsFolder } from "@wolfpack/connections";

const IGNORE = "/connections";

/** The den is synced to backup machines; this folder must not be. The first matching pattern wins, so ours goes first. */
function ignoreInSync(den: string): undefined {
  const path = join(den, ".stignore");
  let text = "";
  let mode: number | undefined;
  let link = false;
  try {
    const stat = lstatSync(path);
    link = stat.isSymbolicLink();
    if (!link) mode = stat.mode & 0o777;
    text = readFileSync(path, "utf8");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") throw new StoreError(`${path} cannot be read (${code})`);
  }
  if (text.split(/\r?\n/)[0] === IGNORE) return;
  if (link) throw new StoreError(`${path} is a link; add ${IGNORE} as the first line of the file it points to`);
  writeAtomic(den, ".stignore", `${IGNORE}\n${text}`, mode === undefined ? {} : { mode });
}

function assertIgnored(den: string): undefined {
  let first: string | undefined;
  try {
    first = readFileSync(join(den, ".stignore"), "utf8").split(/\r?\n/)[0];
  } catch {
    first = undefined;
  }
  if (first !== IGNORE) throw new StoreError("sign-ins are not kept out of the den's sync, so none is saved");
}

export const denFolder = (den: string): ConnectionsFolder => ({
  path: join(den, "connections"),
  keepHere: () => ignoreInSync(den),
  assertKeptHere: () => assertIgnored(den),
});

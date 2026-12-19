/** Small async file operations the text file port lacks: rename aside, remove, strict directory listing (work-wolfpack-Xh0dUUm). */
import { readdir, rename, rm } from "node:fs/promises";

export interface FileOpsPort {
  /** Rename a file; rejects on failure. */
  rename(from: string, to: string): Promise<void>;
  /** Remove a file; a missing file is fine. */
  remove(path: string): Promise<void>;
  /** File names in a directory, `undefined` when it does not exist (ENOENT). Every other error is rethrown. */
  listIfExists(dir: string): Promise<string[] | undefined>;
}

export function createFileOpsPort(): FileOpsPort {
  return {
    rename,
    remove: (path) => rm(path, { force: true }),
    async listIfExists(dir) {
      try {
        return await readdir(dir);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw e;
      }
    },
  };
}

/** Text file port: the disk reads and writes of hubd's small JSON stores. No parsing, no error policy (work-wolfpack-Xh0dUUm). */
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { writeFileAtomic } from "@wolfpack/memory";

export interface TextFilePort {
  /** The file as utf8, or `undefined` when it does not exist (ENOENT). Every other error is rethrown. */
  read(path: string): Promise<string | undefined>;
  /** Write atomically (temp file, then rename). */
  writeAtomic(path: string, text: string): Promise<void>;
  /** `mkdir -p`. */
  ensureDir(dir: string): Promise<void>;
  /** File names in a directory; `[]` when it cannot be read. */
  list(dir: string): Promise<string[]>;
  /** Rename a file; rejects on failure. */
  rename(from: string, to: string): Promise<void>;
  /** Remove a file; a missing file is fine. */
  remove(path: string): Promise<void>;
  /** `rm -rf`: a directory tree or a file; a missing path is fine. */
  removeTree(path: string): Promise<void>;
  /** File names in a directory, `undefined` when it does not exist (ENOENT). Every other error is rethrown. */
  listIfExists(dir: string): Promise<string[] | undefined>;
  /** mtime and size of a path (links followed). Rejects when it cannot be read. */
  stat(path: string): Promise<{ mtimeMs: number; size: number }>;
  /** Write `<path>.tmp` with the default mode, then rename over `path`. No mkdir, no cleanup of the tmp on failure. */
  writeViaTmp(path: string, text: string): Promise<void>;
}

export function createTextFilePort(): TextFilePort {
  return {
    async read(path) {
      try {
        return await readFile(path, "utf8");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw e;
      }
    },
    writeAtomic: (path, text) => writeFileAtomic(path, text),
    async ensureDir(dir) {
      await mkdir(dir, { recursive: true });
    },
    list: (dir) => readdir(dir).catch(() => [] as string[]),
    rename,
    remove: (path) => rm(path, { force: true }),
    removeTree: (path) => rm(path, { recursive: true, force: true }),
    async stat(path) {
      const st = await stat(path);
      return { mtimeMs: st.mtimeMs, size: st.size };
    },
    async listIfExists(dir) {
      try {
        return await readdir(dir);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw e;
      }
    },
    async writeViaTmp(path, text) {
      const tmp = `${path}.tmp`;
      await writeFile(tmp, text);
      await rename(tmp, path);
    },
  };
}

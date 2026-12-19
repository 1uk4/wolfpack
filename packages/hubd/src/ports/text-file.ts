/** Text file port: the disk reads and writes of hubd's small JSON stores. No parsing, no error policy (work-wolfpack-Xh0dUUm). */
import { mkdir, readdir, readFile } from "node:fs/promises";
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
  };
}

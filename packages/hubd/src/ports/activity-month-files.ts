/** Activity ledger files: the sync disk calls of the activity store (work-wolfpack-Xh0dUUm). Sync on purpose: `append` returns only once the row is on disk. */
import { appendFileSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";

export interface ActivityMonthFilesPort {
  /** The file as utf8, or `undefined` when it cannot be read. */
  readText(file: string): string | undefined;
  /** File names in a directory. Throws when it cannot be read. */
  listNames(dir: string): string[];
  /** Size in bytes. Throws when the file is missing. */
  sizeOf(file: string): number;
  /** `mkdir -p` the directory, then append `text` (no atomic write, no fsync). */
  append(dir: string, file: string, text: string): void;
}

export function createActivityMonthFilesPort(): ActivityMonthFilesPort {
  return {
    readText(file) {
      try {
        return readFileSync(file, "utf8");
      } catch {
        return undefined;
      }
    },
    listNames: (dir) => readdirSync(dir),
    sizeOf: (file) => statSync(file).size,
    append(dir, file, text) {
      mkdirSync(dir, { recursive: true });
      appendFileSync(file, text);
    },
  };
}

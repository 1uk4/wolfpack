/** Disk calls of `hubd work-compact` (work-wolfpack-Xh0dUUm). All sync: it is an offline command holding the writer lock. */
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { atomicWrite } from "@wolfpack/engine";

export interface WorkCompactFilesPort {
  exists(path: string): boolean;
  /** The file as utf8. Throws when it cannot be read. */
  readText(file: string): string;
  /** `mkdir -p`. */
  ensureDir(dir: string): void;
  copy(from: string, to: string): void;
  /** Replace the file: parent dir created, temp file `<file>.tmp-<pid>-<ms>`, then rename. */
  replace(file: string, text: string): void;
  /** Delete a file; no error when it is not there. */
  remove(file: string): void;
}

export function createWorkCompactFilesPort(): WorkCompactFilesPort {
  return {
    exists: (path) => existsSync(path),
    readText: (file) => readFileSync(file, "utf-8"),
    ensureDir(dir) {
      mkdirSync(dir, { recursive: true });
    },
    copy: (from, to) => copyFileSync(from, to),
    replace: (file, text) => atomicWrite(file, text),
    remove(file) {
      rmSync(file, { force: true });
    },
  };
}

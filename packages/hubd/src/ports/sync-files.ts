/**
 * Sync file port: the disk access of four small stores that stay synchronous (machine-keys, work-state, crawl-endpoints, kb-digest-refresh).
 * A separate file from TextFilePort because the async port must not grow sync twins. No parsing, no error policy (work-wolfpack-Xh0dUUm).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface FileStat {
  mtimeMs: number;
  size: number;
  ino: number;
}

export interface SyncFilePort {
  exists(path: string): boolean;
  /** The file as utf8, or `undefined` when it does not exist (ENOENT). Every other error is rethrown. */
  readSync(path: string): string | undefined;
  /** File names in a directory. Throws when it cannot be read. */
  listSync(dir: string): string[];
  /** Stat of a path; `undefined` on any error. */
  stat(path: string): FileStat | undefined;
  /** `mkdir -p` the parent, write `<path>.tmp` with mode 0600, rename over `path`. */
  writeSecretSync(path: string, text: string): void;
}

export function createSyncFilePort(): SyncFilePort {
  return {
    exists: (path) => existsSync(path),
    readSync(path) {
      try {
        return readFileSync(path, "utf8");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw e;
      }
    },
    listSync: (dir) => readdirSync(dir),
    stat(path) {
      try {
        const st = statSync(path);
        return { mtimeMs: st.mtimeMs, size: st.size, ino: st.ino };
      } catch {
        return undefined;
      }
    },
    writeSecretSync(path, text) {
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.tmp`;
      writeFileSync(tmp, text, { mode: 0o600 });
      renameSync(tmp, path);
    },
  };
}

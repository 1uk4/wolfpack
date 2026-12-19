/** File port for the activity history, work idempotency, usage and kb-usage stores: the sync and async disk calls they make, unchanged (work-wolfpack-Xh0dUUm). */
import { chmodSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, statSync, writeFileSync, writeSync } from "node:fs";
import { rename } from "node:fs/promises";

export interface B6FilesPort {
  /** mtime and size, or `undefined` when the file cannot be stat'ed. */
  stat(path: string): { mtimeMs: number; size: number } | undefined;
  /** Sync utf8 read; `undefined` on ENOENT, every other error rethrown. */
  readSync(path: string): string | undefined;
  /** Sync `mkdir -p`. */
  ensureDirSync(dir: string): void;
  /** Sync chmod; errors propagate. */
  chmodSync(path: string, mode: number): void;
  /** Open for append with `mode` on creation, write `text`, fsync, close. */
  appendSync(path: string, text: string, mode: number): void;
  /** Write `<path>.tmp` with `mode` (chmod'ed again), fsync it, rename over `path`. */
  replaceSync(path: string, text: string, mode: number): void;
  /** Async rename. */
  rename(from: string, to: string): Promise<void>;
}

export function createB6FilesPort(): B6FilesPort {
  return {
    stat(path) {
      try {
        const s = statSync(path);
        return { mtimeMs: s.mtimeMs, size: s.size };
      } catch {
        return undefined;
      }
    },
    readSync(path) {
      try {
        return readFileSync(path, "utf8");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw e;
      }
    },
    ensureDirSync(dir) {
      mkdirSync(dir, { recursive: true });
    },
    chmodSync,
    appendSync(path, text, mode) {
      const fd = openSync(path, "a", mode);
      try {
        writeSync(fd, text);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    },
    replaceSync(path, text, mode) {
      const tmp = `${path}.tmp`;
      writeFileSync(tmp, text, { mode });
      chmodSync(tmp, mode); // writeFileSync's mode is masked by the umask and ignored for an existing tmp
      const fd = openSync(tmp, "r");
      try { fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(tmp, path);
    },
    rename,
  };
}

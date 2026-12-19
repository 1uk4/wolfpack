/** Synchronous file port for the hubd stores whose callers are synchronous (work-wolfpack-Xh0dUUm). Sync stays sync: no async wrapper. */
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, watch as fsWatch, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface SyncStoreFilesPort {
  /** The file as utf8, or `undefined` when it does not exist. Read errors on an existing file are thrown. */
  readIfExists(path: string): string | undefined;
  /** `mkdir -p` the parent, write `<path>.<pid>.tmp`, rename over `path`. Default file mode. */
  writeViaTmp(path: string, text: string): void;
  /** File names in a directory; throws when unreadable. */
  list(dir: string): string[];
  /** Modification time (ms) of the entry itself, symlinks not followed. Throws when missing. */
  mtimeMs(path: string): number;
  /** Unlink a file; throws when missing. */
  remove(path: string): void;
  /** Watch a directory; the callback gets the changed name. Returns a closer. Throws when it cannot watch. */
  watchDir(dir: string, onEvent: (name: string | null | undefined) => void, onError?: () => void): () => void;
}

export function createSyncStoreFilesPort(): SyncStoreFilesPort {
  return {
    readIfExists: (path) => (existsSync(path) ? readFileSync(path, "utf8") : undefined),
    writeViaTmp(path, text) {
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, text);
      renameSync(tmp, path);
    },
    list: (dir) => readdirSync(dir),
    mtimeMs: (path) => lstatSync(path).mtimeMs,
    remove: (path) => unlinkSync(path),
    watchDir(dir, onEvent, onError) {
      const w = fsWatch(dir, (_ev, name) => onEvent(name === null || name === undefined ? name : String(name)));
      w.on("error", () => onError?.());
      return () => w.close();
    },
  };
}

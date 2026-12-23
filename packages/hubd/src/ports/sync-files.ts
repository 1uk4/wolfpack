/**
 * Sync file port: the disk access of hubd's stores whose callers are synchronous (machine-keys, work-state, crawl-endpoints,
 * kb-digest-refresh, rebuild-requests, sweep-progress, activity, work-compact, work-orphans, kb-activity).
 * A separate file from TextFilePort because the async port must not grow sync twins.
 * Primitives only, no parsing and no error policy: each service adapts the result to its own old behaviour (work-wolfpack-Xh0dUUm).
 * The four writes stay distinct on purpose: they differ in tmp name, mode and sequence, and so in the bytes and files left on disk.
 */
import {
  accessSync,
  readSync,
  unlinkSync,
  appendFileSync,
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  fsyncSync,
  linkSync,
  openSync,
  realpathSync,
  writeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  watch as fsWatch,
  writeFileSync,
} from "node:fs";
import { open as openAsync, readdir as readdirAsync, stat as statAsync, unlink as unlinkAsync } from "node:fs/promises";
import { dirname, join } from "node:path";
import { atomicWrite } from "@wolfpack/engine";

interface FileStat {
  mtimeMs: number;
  size: number;
  ino: number;
}

export interface SyncFilePort {
  exists(path: string): boolean;
  /** The file as utf8, or `undefined` when it does not exist (ENOENT). Every other error is rethrown. */
  read(path: string): string | undefined;
  /** File names in a directory. Throws when it cannot be read. */
  list(dir: string): string[];
  /** Stat of a path (links followed); `undefined` on any error. */
  stat(path: string): FileStat | undefined;
  /** Stat of the entry itself (links not followed); `undefined` on any error. */
  lstat(path: string): FileStat | undefined;
  /** `mkdir -p`. */
  ensureDir(dir: string): void;
  copy(from: string, to: string): void;
  /** Delete a file; no error when it is not there. */
  remove(path: string): void;
  /** `rm -rf`: a directory tree or a file; a missing path is fine. */
  removeTree(path: string): void;
  /** chmod; errors propagate. */
  chmod(path: string, mode: number): void;
  /** True when the path is a directory the process can list and enter (R and X); false on any error. */
  isReadableDir(dir: string): boolean;
  /** Watch a directory; the callback gets the changed name. Returns a closer. Throws when it cannot watch. */
  watchDir(dir: string, onEvent: (name: string | null | undefined) => void, onError?: () => void): () => void;
  /** `mkdir -p` the parent, write `<path>.tmp` with mode 0600, rename over `path`. */
  writeSecret(path: string, text: string): void;
  /** `mkdir -p` the parent, write `<path>.<pid>.tmp` with the default mode, rename over `path`. */
  writeViaPidTmp(path: string, text: string): void;
  /** The engine's atomic write: parent created, temp file `<file>.tmp-<pid>-<ms>`, rename. */
  replaceAtomic(file: string, text: string): void;
  /** Open for append with `mode` on creation, write `text`, fsync, close. */
  appendFsync(path: string, text: string, mode: number): void;
  /** Write `<path>.tmp` with `mode` (chmod'ed again), fsync it, rename over `path`. No mkdir. */
  replaceFsync(path: string, text: string, mode: number): void;
  /** `mkdir -p` the directory, then append `text` to `file` (no atomic write, no fsync). */
  appendInDir(dir: string, file: string, text: string): void;
  /** The file's bytes. Throws when it cannot be read. */
  readBytes(path: string): Buffer;
  /** Kind of the entry itself (links not followed); `undefined` only when it does not exist (ENOENT), every other error is rethrown. */
  kind(path: string): "file" | "dir" | "symlink" | "other" | undefined;
  /** realpath; throws when it cannot be resolved. */
  realpath(path: string): string;
  /** Plain `writeFileSync(path, text)`: default mode, no tmp, no fsync. */
  writeText(path: string, text: string): void;
  /** `mkdir`, optionally `-p` and with `mode`; no chmod afterwards. */
  mkdir(dir: string, opts?: { recursive?: boolean; mode?: number }): void;
  rename(from: string, to: string): void;
  /** Hard link `from` to `to`; EEXIST propagates (no clobber). */
  link(from: string, to: string): void;
  /** Create a new file (flag `wx`, fails when present) with `mode`, then chmod it to `mode`. */
  writeNew(path: string, data: Buffer | string, mode: number): void;
  /** Open `path` for writing (`w`, `mode` on creation), write `text`, fsync, close. No tmp naming, no rename. */
  createFsynced(path: string, text: string, mode: number): void;
  /** fsync a directory. Throws when it cannot be opened or synced. */
  syncDir(dir: string): void;
  /** Names of the sub-directories of `dir` (entries that are directories themselves, links not followed). Throws when it cannot be read. */
  listDirs(dir: string): string[];
  /** Plain `writeFileSync(path, text, { mode })`: `mode` applies on creation only (umask-masked), no tmp, no fsync. */
  writeWithMode(path: string, text: string, mode: number): void;
  /** Stat of a path (links followed) that throws when it cannot be read, with whether it is a regular file. */
  statStrict(path: string): FileStat & { isFile: boolean };
  /** Entries of `dir` with their own kind (links not followed). Throws when it cannot be read. */
  listEntries(dir: string): { name: string; kind: "file" | "dir" | "symlink" | "other" }[];
  /** ns-resolution lstat (links not followed); `undefined` only when it does not exist (ENOENT), every other error is rethrown. */
  lstatNs(
    path: string,
  ): { kind: "file" | "dir" | "symlink" | "other"; mtimeMs: number; mtimeNs: bigint; ctimeNs: bigint; size: bigint; ino: bigint } | undefined;
  /** Create a new file (flag `wx`, fails when present) with the default mode: no chmod, no tmp. */
  writeExclusive(path: string, text: string): void;
  /** `mkdir -p` the parent, write `<path>.tmp` with the default mode, rename over `path`. */
  writeViaTmp(path: string, text: string): void;
  /** `length` bytes of the file from `offset` (open `r`, one `readSync`, closed in a `finally`). Throws when it cannot be opened or read. */
  readBytesFrom(path: string, offset: number, length: number): Buffer;
  /** Delete one file; every error propagates, ENOENT included (unlike `remove`). */
  unlink(path: string): void;
  /** True when `path` (links followed) is a directory; false on any error. */
  isDirectory(path: string): boolean;
}

export function createSyncFilePort(): SyncFilePort {
  const toStat = (st: { mtimeMs: number; size: number; ino: number }): FileStat => ({ mtimeMs: st.mtimeMs, size: st.size, ino: st.ino });
  return {
    exists: (path) => existsSync(path),
    read(path) {
      try {
        return readFileSync(path, "utf8");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw e;
      }
    },
    list: (dir) => readdirSync(dir),
    stat(path) {
      try {
        return toStat(statSync(path));
      } catch {
        return undefined;
      }
    },
    lstat(path) {
      try {
        return toStat(lstatSync(path));
      } catch {
        return undefined;
      }
    },
    ensureDir(dir) {
      mkdirSync(dir, { recursive: true });
    },
    copy: (from, to) => copyFileSync(from, to),
    remove(path) {
      rmSync(path, { force: true });
    },
    removeTree(path) {
      rmSync(path, { recursive: true, force: true });
    },
    chmod: (path, mode) => chmodSync(path, mode),
    appendFsync(path, text, mode) {
      const fd = openSync(path, "a", mode);
      try {
        writeSync(fd, text);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    },
    replaceFsync(path, text, mode) {
      const tmp = `${path}.tmp`;
      writeFileSync(tmp, text, { mode });
      chmodSync(tmp, mode); // writeFileSync's mode is masked by the umask and ignored for an existing tmp
      const fd = openSync(tmp, "r");
      try {
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(tmp, path);
    },
    isReadableDir(dir) {
      try {
        if (!existsSync(dir) || !statSync(dir).isDirectory()) return false;
        accessSync(dir, constants.R_OK | constants.X_OK);
        return true;
      } catch {
        return false;
      }
    },
    watchDir(dir, onEvent, onError) {
      const w = fsWatch(dir, (_ev, name) => onEvent(name === null || name === undefined ? name : String(name)));
      w.on("error", () => onError?.());
      return () => w.close();
    },
    writeSecret(path, text) {
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.tmp`;
      writeFileSync(tmp, text, { mode: 0o600 });
      renameSync(tmp, path);
    },
    writeViaPidTmp(path, text) {
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, text);
      renameSync(tmp, path);
    },
    replaceAtomic: (file, text) => atomicWrite(file, text),
    readBytes: (path) => readFileSync(path),
    kind(path) {
      let st;
      try {
        st = lstatSync(path);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw e;
      }
      return st.isSymbolicLink() ? "symlink" : st.isDirectory() ? "dir" : st.isFile() ? "file" : "other";
    },
    realpath: (path) => realpathSync(path),
    writeText(path, text) {
      writeFileSync(path, text);
    },
    mkdir(dir, opts) {
      mkdirSync(dir, opts);
    },
    rename: (from, to) => renameSync(from, to),
    link: (from, to) => linkSync(from, to),
    writeNew(path, data, mode) {
      writeFileSync(path, data, { flag: "wx", mode });
      chmodSync(path, mode);
    },
    createFsynced(path, text, mode) {
      const fd = openSync(path, "w", mode);
      try {
        writeSync(fd, text);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    },
    syncDir(dir) {
      const fd = openSync(dir, "r");
      try {
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    },
    listDirs: (dir) =>
      readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name),
    writeWithMode(path, text, mode) {
      writeFileSync(path, text, { mode });
    },
    statStrict(path) {
      const st = statSync(path);
      return { ...toStat(st), isFile: st.isFile() };
    },
    appendInDir(dir, file, text) {
      mkdirSync(dir, { recursive: true });
      appendFileSync(file, text);
    },
    listEntries: (dir) =>
      readdirSync(dir, { withFileTypes: true }).map((e) => ({
        name: e.name,
        kind: e.isSymbolicLink() ? "symlink" : e.isDirectory() ? "dir" : e.isFile() ? "file" : "other",
      })),
    lstatNs(path) {
      const st = lstatSync(path, { bigint: true, throwIfNoEntry: false });
      if (!st) return undefined;
      return {
        kind: st.isSymbolicLink() ? "symlink" : st.isDirectory() ? "dir" : st.isFile() ? "file" : "other",
        mtimeMs: Number(st.mtimeMs),
        mtimeNs: st.mtimeNs,
        ctimeNs: st.ctimeNs,
        size: st.size,
        ino: st.ino,
      };
    },
    writeExclusive(path, text) {
      writeFileSync(path, text, { flag: "wx" });
    },
    writeViaTmp(path, text) {
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.tmp`;
      writeFileSync(tmp, text);
      renameSync(tmp, path);
    },
    readBytesFrom(path, offset, length) {
      const buf = Buffer.alloc(length);
      const fd = openSync(path, "r");
      try {
        readSync(fd, buf, 0, buf.length, offset);
      } finally {
        closeSync(fd);
      }
      return buf;
    },
    unlink: (path) => unlinkSync(path),
    isDirectory(path) {
      try {
        return statSync(path).isDirectory();
      } catch {
        return false;
      }
    },
  };
}

/** fsync an existing file with fs.promises (off the event loop). */
export async function fsyncFileAsync(path: string): Promise<void> {
  const fh = await openAsync(path, "r+");
  try {
    await fh.sync();
  } finally {
    await fh.close();
  }
}

/** Remove a file with fs.promises; a missing file is fine. */
export async function removeFileAsync(path: string): Promise<void> {
  await unlinkAsync(path).catch(() => undefined);
}

/** In each sub-directory of `root`, remove the files whose name matches `pattern` and whose mtime is older than `maxAgeMs` before `nowMs`. Best effort, never throws; returns how many were removed. */
export async function removeStaleInSubdirs(root: string, pattern: RegExp, nowMs: number, maxAgeMs: number): Promise<number> {
  let removed = 0;
  try {
    for (const sub of await readdirAsync(root, { withFileTypes: true })) {
      if (!sub.isDirectory()) continue;
      for (const name of await readdirAsync(join(root, sub.name)).catch(() => [] as string[])) {
        if (!pattern.test(name)) continue;
        const f = join(root, sub.name, name);
        try {
          if (nowMs - (await statAsync(f)).mtimeMs > maxAgeMs) {
            await unlinkAsync(f);
            removed++;
          }
        } catch {
          /* raced with its owner: fine */
        }
      }
    }
  } catch {
    /* no lanes yet */
  }
  return removed;
}

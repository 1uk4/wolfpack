/** Durable file port: the synchronous disk primitives of the KB write path (kb-commits: durable writes, ledger rollback, the writer lock, plain reads) (work-wolfpack-Xh0dUUm). Steps, flags, modes and tmp names are the on-disk contract. No parsing, no error policy: callers decide what ENOENT means. */
import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname } from "node:path";

export interface DurableFilesPort {
  /** open `r`, fsync, close. Throws every error as is. */
  fsyncPath(path: string): void;
  /** fsyncPath, except EINVAL, EPERM, ENOTSUP and ENOENT (a platform or dir that cannot be fsynced) are swallowed. */
  fsyncDir(dir: string): void;
  /** `mkdir -p` (default mode), then fsyncDir of the parent of every directory it created (deepest first). */
  mkdirDurable(dir: string): void;
  /** mkdirDurable of the parent, tmp `<file>.tmp-<pid>-<8 hex>` (open `w`, 0644, write, fsync, close), rename onto `file`, fsyncDir of the parent. A failure removes the tmp and rethrows. */
  writeDurable(file: string, data: string | Buffer): void;
  /** rm with force, then fsyncDir of the parent. */
  removeDurable(file: string): void;
  /** Size in bytes, undefined when the file is absent. */
  size(file: string): number | undefined;
  /** `len` bytes at `offset` (open `r`, read, close). */
  readAt(file: string, offset: number, len: number): Buffer;
  /** truncate to `size` (no fsync: the caller fsyncs with fsyncPath). */
  truncate(file: string, size: number): void;
  /** The file as utf8. Throws every error as is. */
  readText(file: string): string;
  /** The file's bytes. Throws every error as is. */
  readBytes(file: string): Buffer;
  exists(path: string): boolean;
  /** Names in a directory. Throws every error as is. */
  readdir(dir: string): string[];
  /** lstat; undefined when the path is absent. */
  lstat(path: string): { isSymbolicLink: boolean; isDirectory: boolean; isFile: boolean } | undefined;
  /** mtime in ms; undefined when the path is absent. */
  mtimeMs(path: string): number | undefined;
  /** rm with force (no fsync). */
  rm(path: string): void;
  /** `mkdir -p`, default mode, no fsync. */
  mkdir(dir: string): void;
  /** Append `text` (appendFile, no fsync). */
  append(file: string, text: string): void;
  /** Write `text` with `mode` (writeFile, not atomic). */
  writeFile(file: string, text: string, mode: number): void;
  /** Hard-link `existing` at `path`. Throws EEXIST when `path` is taken. */
  link(existing: string, path: string): void;
}

export function createDurableFilesPort(): DurableFilesPort {
  const fsyncPath = (p: string): void => {
    const fd = openSync(p, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  };
  const fsyncDir = (dir: string): void => {
    try {
      fsyncPath(dir);
    } catch (e) {
      const c = (e as NodeJS.ErrnoException).code;
      if (c === "EINVAL" || c === "EPERM" || c === "ENOTSUP" || c === "ENOENT") return;
      throw e;
    }
  };
  const mkdirDurable = (dir: string): void => {
    const created: string[] = [];
    for (let c = dir; !existsSync(c); c = dirname(c)) created.push(c);
    if (created.length === 0) return;
    mkdirSync(dir, { recursive: true });
    for (const d of created) fsyncDir(dirname(d));
  };
  return {
    fsyncPath,
    fsyncDir,
    mkdirDurable,
    writeDurable(file, data) {
      mkdirDurable(dirname(file));
      const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
      try {
        const fd = openSync(tmp, "w", 0o644);
        try {
          writeSync(fd, typeof data === "string" ? Buffer.from(data, "utf8") : data);
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
        renameSync(tmp, file);
      } catch (e) {
        rmSync(tmp, { force: true });
        throw e;
      }
      fsyncDir(dirname(file));
    },
    removeDurable(file) {
      rmSync(file, { force: true });
      fsyncDir(dirname(file));
    },
    size: (file) => statSync(file, { throwIfNoEntry: false })?.size,
    readAt(file, offset, len) {
      const got = Buffer.alloc(len);
      const fd = openSync(file, "r");
      try {
        readSync(fd, got, 0, len, offset);
      } finally {
        closeSync(fd);
      }
      return got;
    },
    truncate: (file, size) => truncateSync(file, size),
    readText: (file) => readFileSync(file, "utf8"),
    readBytes: (file) => readFileSync(file),
    exists: (path) => existsSync(path),
    readdir: (dir) => readdirSync(dir),
    lstat(path) {
      const st = lstatSync(path, { throwIfNoEntry: false });
      return st ? { isSymbolicLink: st.isSymbolicLink(), isDirectory: st.isDirectory(), isFile: st.isFile() } : undefined;
    },
    mtimeMs: (path) => statSync(path, { throwIfNoEntry: false })?.mtimeMs,
    rm: (path) => rmSync(path, { force: true }),
    mkdir: (dir) => void mkdirSync(dir, { recursive: true }),
    append: (file, text) => appendFileSync(file, text),
    writeFile: (file, text, mode) => writeFileSync(file, text, { mode }),
    link: (existing, path) => linkSync(existing, path),
  };
}

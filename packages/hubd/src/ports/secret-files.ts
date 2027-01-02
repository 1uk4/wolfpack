/** Secret file port: the synchronous disk primitives behind auth's token store, its lock and the hub signing key (work-wolfpack-Xh0dUUm). Modes, tmp names and call order are the on-disk contract. No parsing, no error policy: callers decide what ENOENT means. */
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname } from "node:path";

export interface SecretFilesPort {
  /** The file as utf8. Throws every error as is (ENOENT included). */
  read(path: string): string;
  /** `mkdir -p`, with `mode` for the directories it creates when given. */
  ensureDir(dir: string, mode?: number): void;
  /** mkdir -p of the parent, write `<file>.<pid>.<8 hex>.tmp` (mode 0600), rename onto `file`, chmod `file` 0600 (errors ignored). A failed rename leaves the tmp file behind. `durable`: fsync the file before the rename and the directory after it. */
  writeAtomic(file: string, text: string, opts?: { durable?: boolean }): void;
  /** Stamp of the file (mtime and ctime ns, size, inode) and its mtime in ms. Throws when it cannot be statted. */
  stat(path: string): { mtimeNs: bigint; ctimeNs: bigint; size: bigint; ino: bigint; mtimeMs: number };
  /** mtime in ms. Throws when it cannot be statted. */
  mtimeMs(path: string): number;
  /** Permission bits (`mode & 0o777`). Throws when it cannot be statted. */
  permissions(path: string): number;
  owner(path: string): number;
  /** Create the lock exclusively (`wx`, mode 0600) holding `nonce`. Throws EEXIST when it is taken. */
  createLock(lock: string, nonce: string): void;
  /** Remove the lock only while it still holds `nonce`. Throws when the lock cannot be read. */
  releaseLock(lock: string, nonce: string): void;
  /** Rename (atomic move aside). Throws on failure. */
  rename(from: string, to: string): void;
  /** Hard-link `existing` at `path`. Throws EEXIST when `path` is taken. */
  link(existing: string, path: string): void;
  /** Remove a file. Throws on failure. */
  unlink(path: string): void;
  /** Publish `text` at `file` only if nothing is there: tmp `<file>.<pid>.<8 hex>.tmp` (mode 0600, chmod 0600), hard link into place, always unlink the tmp. EEXIST (another writer won) is swallowed; any other error is thrown. */
  createExclusive(file: string, text: string): void;
}

function syncDirectory(dir: string): void {
  try {
    const fd = openSync(dir, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    /* not every platform can open or sync a directory */
  }
}

export function createSecretFilesPort(): SecretFilesPort {
  const tmpName = (file: string) => `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  return {
    read: (path) => readFileSync(path, "utf8"),
    ensureDir(dir, mode) {
      mkdirSync(dir, mode === undefined ? { recursive: true } : { recursive: true, mode });
    },
    writeAtomic(file, text, opts) {
      mkdirSync(dirname(file), { recursive: true });
      const tmp = tmpName(file);
      try {
        writeFileSync(tmp, text, { mode: 0o600, flush: opts?.durable === true });
        renameSync(tmp, file);
      } catch (e) {
        try {
          unlinkSync(tmp);
        } catch {
          /* tmp may not exist; keep the original error */
        }
        throw e;
      }
      try {
        chmodSync(file, 0o600);
      } catch {
        /* best effort */
      }
      if (opts?.durable) syncDirectory(dirname(file));
    },
    owner: (path) => statSync(path).uid,
    stat(path) {
      const st = statSync(path, { bigint: true });
      return { mtimeNs: st.mtimeNs, ctimeNs: st.ctimeNs, size: st.size, ino: st.ino, mtimeMs: Number(st.mtimeMs) };
    },
    mtimeMs: (path) => statSync(path).mtimeMs,
    permissions: (path) => statSync(path).mode & 0o777,
    createLock(lock, nonce) {
      const fd = openSync(lock, "wx", 0o600);
      try {
        writeSync(fd, nonce);
      } finally {
        closeSync(fd);
      }
    },
    releaseLock(lock, nonce) {
      if (readFileSync(lock, "utf8") === nonce) unlinkSync(lock);
    },
    rename: (from, to) => renameSync(from, to),
    link: (existing, path) => linkSync(existing, path),
    unlink: (path) => unlinkSync(path),
    createExclusive(file, text) {
      const tmp = tmpName(file);
      writeFileSync(tmp, text, { mode: 0o600 });
      try {
        chmodSync(tmp, 0o600);
        linkSync(tmp, file);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      } finally {
        unlinkSync(tmp);
      }
    },
  };
}

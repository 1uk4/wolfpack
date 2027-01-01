import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { StoredSignIn, TokenStore } from "@wolfpack/gateway";
import { ConnectionIdSchema } from "@wolfpack/protocol";
import { StoreError } from "./den-store.js";
import type { ConnectionsFolder } from "./folder.js";

/** Must stay well above the gateway's time limit for one renewal (30 s). */
const WAIT_MS = 60_000;

const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code;

function assertPrivate(path: string, stat: { uid: number; mode: number }): void {
  if (process.getuid && stat.uid !== process.getuid()) throw new StoreError(`${path} is owned by another user`);
  if (stat.mode & 0o077) throw new StoreError(`${path} is open to other users`);
}

/** Undefined only when the file does not exist. */
function readPrivate(path: string): string | undefined {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    if (codeOf(e) === "ENOENT") return undefined;
    throw new StoreError(`${path} cannot be opened (${codeOf(e)})`);
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new StoreError(`${path} is not a file`);
    assertPrivate(path, stat);
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

function syncDir(dir: string): void {
  const fd = openSync(dir, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function writeNew(path: string, text: string): void {
  const fd = openSync(path, "wx", 0o600);
  try {
    writeFileSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function privateDir(dir: string): void {
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (e) {
    if (codeOf(e) !== "EEXIST") throw new StoreError(`${dir} cannot be created (${codeOf(e)})`);
  }
  const stat = lstatSync(dir);
  if (!stat.isDirectory()) throw new StoreError(`${dir} is not a folder`);
  assertPrivate(dir, stat);
}

const busy = (e: unknown) => ((e as { errcode?: number }).errcode ?? 0) % 256 === 5;

/** SQLite's write lock on an empty file per connection: the system frees it when the holder dies, or if it opens and closes that file itself. */
function takeLock(path: string): DatabaseSync | undefined {
  try {
    closeSync(openSync(path, "wx", 0o600));
  } catch (e) {
    if (codeOf(e) !== "EEXIST") throw new StoreError(`${path} cannot be created (${codeOf(e)})`);
  }
  // Never opened to look at it: closing any handle to a file drops this process's locks on it.
  const stat = lstatSync(path);
  if (!stat.isFile()) throw new StoreError(`${path} is not a file`);
  assertPrivate(path, stat);
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path);
    db.exec("BEGIN IMMEDIATE");
    return db;
  } catch (e) {
    db?.close();
    if (busy(e)) return undefined;
    throw new StoreError(`${path} cannot be locked`);
  }
}

function parseSignIn(text: string, path: string): StoredSignIn {
  let raw: StoredSignIn;
  try {
    raw = JSON.parse(text) as StoredSignIn;
  } catch {
    // The parser's own message would quote the file.
    throw new StoreError(`${path} is not readable JSON`);
  }
  const strings = [raw?.session?.issuer, raw?.session?.tokenEndpoint, raw?.session?.client?.id, raw?.session?.client?.authMethod, raw?.tokens?.accessToken];
  if (!strings.every((value) => typeof value === "string") || typeof raw.savedAtMs !== "number") throw new StoreError(`${path} has an unexpected shape`);
  return raw;
}

export interface SignInStore extends TokenStore {
  has(connectionId: string): boolean;
  ids(): string[];
}

export function createSignInStore(folder: ConnectionsFolder, { waitMs = WAIT_MS }: { waitMs?: number } = {}): SignInStore {
  const parent = folder.path;
  const dir = join(parent, "tokens");

  const pathOf = (id: string) => {
    if (!ConnectionIdSchema.safeParse(id).success) throw new StoreError("that is not a connection id");
    return join(dir, `${id}.json`);
  };

  const checked = (id: string) => {
    const path = pathOf(id);
    privateDir(parent);
    privateDir(dir);
    return { path, lock: join(dir, `${id}.lock`), staged: `${id}.tmp-` };
  };

  const read = async (connectionId: string) => {
    const { path } = checked(connectionId);
    const text = readPrivate(path);
    return text === undefined ? undefined : parseSignIn(text, path);
  };

  return {
    read,
    has: (connectionId) => existsSync(pathOf(connectionId)),
    ids() {
      try {
        return readdirSync(dir).flatMap((name) => (name.endsWith(".json") ? [name.slice(0, -".json".length)] : []));
      } catch (e) {
        if (codeOf(e) === "ENOENT") return [];
        throw e;
      }
    },
    async locked(connectionId, run) {
      const { path, lock, staged } = checked(connectionId);
      const deadline = Date.now() + waitMs;
      let held = takeLock(lock);
      while (held === undefined) {
        if (Date.now() >= deadline) throw new StoreError(`the sign-in of ${connectionId} is locked by another process; try again`);
        await new Promise((done) => setTimeout(done, 10 + Math.random() * 20));
        held = takeLock(lock);
      }
      try {
        for (const name of readdirSync(dir)) if (name.startsWith(staged)) rmSync(join(dir, name), { force: true });
        return await run({
          read: () => read(connectionId),
          async write(signIn) {
            folder.assertKeptHere();
            const tmp = join(dir, `${staged}${randomBytes(8).toString("hex")}`);
            try {
              writeNew(tmp, JSON.stringify(signIn));
              renameSync(tmp, path);
              syncDir(dir);
            } catch (e) {
              rmSync(tmp, { force: true });
              throw new StoreError(`${path} cannot be written (${codeOf(e)})`);
            }
          },
          async delete() {
            try {
              rmSync(path, { force: true });
              syncDir(dir);
            } catch (e) {
              throw new StoreError(`${path} cannot be removed (${codeOf(e)})`);
            }
          },
        });
      } finally {
        held.close();
      }
    },
  };
}

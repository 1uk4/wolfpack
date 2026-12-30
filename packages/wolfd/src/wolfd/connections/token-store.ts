import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { StoredSignIn, TokenStore } from "@wolfpack/gateway";
import { ConnectionIdSchema } from "@wolfpack/protocol";
import { StoreError } from "./den-store.js";

/** Both must stay well above the gateway's time limit for one renewal (30 s). */
const WAIT_MS = 60_000;
const STALE_MS = 120_000;
const FREE = "free";

const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code;
const random = () => randomBytes(8).toString("hex");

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

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return codeOf(e) !== "ESRCH";
  }
}

// The lock is the highest `<id>.lock.<n>`. It is taken by creating the next one, never by removing a holder's file.
function lockOf(dir: string, id: string, staleMs: number) {
  const prefix = `${id}.lock.`;
  const pathOf = (n: number) => join(dir, `${prefix}${n}`);
  const numbers = () =>
    readdirSync(dir)
      .filter((name) => name.startsWith(prefix))
      .map((name) => Number(name.slice(prefix.length)));
  const top = () => Math.max(0, ...numbers());
  const nonce = random();
  const staged = () => {
    const path = join(dir, `${id}.new-${random()}`);
    return { path, write: (text: string) => writeNew(path, text) };
  };
  const holderOf = (n: number) => {
    const text = readPrivate(pathOf(n));
    if (text === undefined || text === FREE) return text;
    try {
      return JSON.parse(text) as { pid?: unknown; nonce?: unknown };
    } catch {
      return {};
    }
  };

  function abandoned(n: number): boolean {
    const holder = holderOf(n);
    if (holder === FREE) return true;
    if (holder === undefined) return false;
    if (typeof holder.pid === "number" && !alive(holder.pid)) return true;
    try {
      return Date.now() - statSync(pathOf(n)).mtimeMs > staleMs;
    } catch {
      return false;
    }
  }

  function take(): number | undefined {
    const last = top();
    if (last > 0 && !abandoned(last)) return undefined;
    const n = last + 1;
    const own = staged();
    try {
      // A link appears complete or not at all, and fails if the name exists.
      own.write(JSON.stringify({ pid: process.pid, nonce }));
      linkSync(own.path, pathOf(n));
    } catch (e) {
      // ENOENT: the holder cleared our staged file away.
      if (codeOf(e) === "EEXIST" || codeOf(e) === "ENOENT") return undefined;
      throw new StoreError(`${pathOf(n)} cannot be created (${codeOf(e)})`);
    } finally {
      rmSync(own.path, { force: true });
    }
    // We may have counted from an old listing: a higher number means the lock moved on.
    if (top() > n) {
      rmSync(pathOf(n), { force: true });
      return undefined;
    }
    for (const name of readdirSync(dir)) {
      const old = name.startsWith(prefix) && Number(name.slice(prefix.length)) < n;
      if (old || name.startsWith(`${id}.tmp-`) || name.startsWith(`${id}.new-`)) rmSync(join(dir, name), { force: true });
    }
    return n;
  }

  const owns = (n: number) => {
    const holder = holderOf(n);
    return typeof holder === "object" && holder.nonce === nonce && top() === n;
  };

  return {
    take,
    assertHeld(n: number): void {
      if (!owns(n)) throw new StoreError(`the lock was lost to another process: ${id}`);
    },
    release(n: number): void {
      if (!owns(n)) return;
      const free = staged();
      free.write(FREE);
      renameSync(free.path, pathOf(n));
    },
  };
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

/** The den store must have been opened first: it keeps `connections/` out of the den's sync. */
export function createSignInStore(den: string, { waitMs = WAIT_MS, staleMs = STALE_MS }: { waitMs?: number; staleMs?: number } = {}): TokenStore {
  const parent = join(den, "connections");
  const dir = join(parent, "tokens");

  const checked = (id: string) => {
    if (!ConnectionIdSchema.safeParse(id).success) throw new StoreError("that is not a connection id");
    privateDir(parent);
    privateDir(dir);
    return { id, path: join(dir, `${id}.json`) };
  };

  const read = async (connectionId: string) => {
    const { path } = checked(connectionId);
    const text = readPrivate(path);
    return text === undefined ? undefined : parseSignIn(text, path);
  };

  return {
    read,
    async locked(connectionId, run) {
      const { id, path } = checked(connectionId);
      const lock = lockOf(dir, id, staleMs);
      const deadline = Date.now() + waitMs;
      let held = lock.take();
      while (held === undefined) {
        if (Date.now() >= deadline) throw new StoreError(`the sign-in of ${id} is locked by another process; try again`);
        await new Promise((done) => setTimeout(done, 10 + Math.random() * 20));
        held = lock.take();
      }
      const n = held;
      try {
        return await run({
          read: () => read(id),
          async write(signIn) {
            const tmp = join(dir, `${id}.tmp-${random()}`);
            try {
              writeNew(tmp, JSON.stringify(signIn));
              lock.assertHeld(n);
              renameSync(tmp, path);
              syncDir(dir);
            } catch (e) {
              rmSync(tmp, { force: true });
              throw e instanceof StoreError ? e : new StoreError(`${path} cannot be written (${codeOf(e)})`);
            }
          },
          async delete() {
            lock.assertHeld(n);
            try {
              rmSync(path, { force: true });
              syncDir(dir);
            } catch (e) {
              throw new StoreError(`${path} cannot be removed (${codeOf(e)})`);
            }
          },
        });
      } finally {
        try {
          lock.release(n);
        } catch {
          // Left held: it counts as abandoned once this process ends or the lock grows old.
        }
      }
    },
  };
}

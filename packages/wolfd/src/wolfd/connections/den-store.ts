import {
  chmodSync,
  closeSync,
  constants,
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
import { AckConnectionChangeBodySchema, ConnectionChangeIdSchema, ConnectionIdSchema, KeyHeaderSchema, ServiceUrlSchema } from "@wolfpack/protocol";
import type { AckConnectionChangeBody } from "@wolfpack/protocol";
import type { SealPort } from "../ports/connections.js";

/** `attemptId`: the sign-in that made the record. Its tokens are in the sign-in store. */
export type ConnectionRecord = { id: string; changeId: string; url: string; privateOrigin?: string } & (
  | { auth?: undefined; keyHeader: string; key: string; attemptId?: undefined }
  | { auth: "oauth"; attemptId: string; keyHeader?: undefined; key?: undefined }
);

export interface UsedChange {
  id: string;
  at: number;
  result?: AckConnectionChangeBody;
}

/** Per connection: `issuedAt` is the browser's time of the last key taken, `disconnectedAt` retires the id, `signedOut` without `revoked` is under way. */
export type Marks = Record<string, { issuedAt?: number; disconnectedAt?: number; signedOut?: { changeId: string; revoked?: boolean } }>;

export const MARKS_MAX = 1000;

export interface KeyPair {
  publicKey: string;
  privateKey: Uint8Array;
}

const KEYPAIR = "keypair.json";
const USED = "used.json";
const MARKS = "marks.json";
const IGNORE = "/connections";

export class StoreError extends Error {
  override name = "StoreError";
}

const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code;

function assertPrivate(path: string, stat: { uid: number; mode: number }): void {
  if (process.getuid && stat.uid !== process.getuid()) throw new StoreError(`${path} is owned by another user`);
  if (stat.mode & 0o077) throw new StoreError(`${path} is open to other users`);
}

/** Undefined only when the file does not exist; anything else wrong with it throws. */
function readPrivate(path: string): unknown {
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
    try {
      return JSON.parse(readFileSync(fd, "utf8"));
    } catch {
      // The parser's own message would quote the file, which may hold a key.
      throw new StoreError(`${path} is not readable JSON`);
    }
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

/**
 * With `afterRename`, a folder sync that fails once the file is in place is reported there instead of thrown:
 * the caller must not believe the old file is still the one on disk.
 */
function writeAtomic(
  dir: string,
  name: string,
  text: string,
  { mode = 0o600, afterRename }: { mode?: number; afterRename?: (line: string) => void } = {},
): void {
  const path = join(dir, name);
  const tmp = `${path}.tmp`;
  rmSync(tmp, { force: true });
  try {
    const fd = openSync(tmp, "wx", 0o600);
    try {
      writeFileSync(fd, text);
      chmodSync(tmp, mode);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path);
    try {
      syncDir(dir);
    } catch (e) {
      if (!afterRename) throw e;
      afterRename(`${path} was written, but its folder could not be synced (${codeOf(e)})`);
    }
  } catch (e) {
    rmSync(tmp, { force: true });
    throw new StoreError(`${path} cannot be written (${codeOf(e)})`);
  }
}

/** The den is synced to backup machines; this folder must not be. The first matching pattern wins, so ours goes first. */
export function ignoreInSync(den: string): void {
  const path = join(den, ".stignore");
  let text = "";
  let mode: number | undefined;
  let link = false;
  try {
    const stat = lstatSync(path);
    link = stat.isSymbolicLink();
    if (!link) mode = stat.mode & 0o777;
    text = readFileSync(path, "utf8");
  } catch (e) {
    if (codeOf(e) !== "ENOENT") throw new StoreError(`${path} cannot be read (${codeOf(e)})`);
  }
  if (text.split(/\r?\n/)[0] === IGNORE) return;
  if (link) throw new StoreError(`${path} is a link; add ${IGNORE} as the first line of the file it points to`);
  writeAtomic(den, ".stignore", `${IGNORE}\n${text}`, mode === undefined ? {} : { mode });
}

function parseRecord(raw: unknown, id: string): ConnectionRecord {
  const r = raw as ConnectionRecord;
  const ok =
    r?.id === id &&
    ConnectionChangeIdSchema.safeParse(r.changeId).success &&
    ServiceUrlSchema.safeParse(r.url).success &&
    (r.auth === "oauth"
      ? ConnectionChangeIdSchema.safeParse(r.attemptId).success
      : r.auth === undefined && typeof r.key === "string" && KeyHeaderSchema.safeParse(r.keyHeader).success) &&
    (r.privateOrigin === undefined || typeof r.privateOrigin === "string");
  if (!ok) throw new StoreError(`the stored connection ${id} has an unexpected shape`);
  return r;
}

/** Throws when the file is there but unusable: an empty list would let an old change be replayed. */
function readUsed(dir: string): UsedChange[] {
  const raw = readPrivate(join(dir, USED)) ?? [];
  const ok =
    Array.isArray(raw) &&
    raw.every(
      (u: UsedChange) =>
        ConnectionChangeIdSchema.safeParse(u?.id).success &&
        Number.isFinite(u.at) &&
        (u.result === undefined || AckConnectionChangeBodySchema.safeParse(u.result).success),
    );
  if (!ok) throw new StoreError(`${join(dir, USED)} has an unexpected shape`);
  return raw as UsedChange[];
}

const holdsRecords = (dir: string) => readdirSync(dir).some((name) => ConnectionIdSchema.safeParse(name.replace(/\.json$/, "")).success);

function readMarks(dir: string): Marks {
  const path = join(dir, MARKS);
  const raw = readPrivate(path);
  if (raw === undefined) {
    if (holdsRecords(dir) || readUsed(dir).some((u) => u.result?.ok))
      throw new StoreError(`${path} is missing; restore it, or 5 minutes after the last key or disconnect write {} to it with mode 600`);
    return {};
  }
  const time = (t: unknown) => t === undefined || Number.isFinite(t);
  const signOut = (s: Marks[string]["signedOut"]) =>
    s === undefined || (typeof s?.changeId === "string" && (s.revoked === undefined || typeof s.revoked === "boolean"));
  const ok =
    typeof raw === "object" &&
    raw !== null &&
    Object.values(raw).every((m: Marks[string]) => m !== null && time(m?.issuedAt) && time(m?.disconnectedAt) && signOut(m?.signedOut));
  if (!ok) throw new StoreError(`${path} has an unexpected shape`);
  return raw as Marks;
}

export function createDenStore(den: string) {
  const dir = join(den, "connections");
  const fileOf = (id: string) => `${ConnectionIdSchema.parse(id)}.json`;
  return {
    open(report: (message: string) => void): void {
      try {
        ignoreInSync(den);
      } catch (e) {
        // Reading and disconnecting still work; saving a key checks again and refuses.
        report((e as Error).message);
      }
      try {
        mkdirSync(dir, { mode: 0o700 });
        syncDir(den);
      } catch (e) {
        if (codeOf(e) !== "EEXIST") throw new StoreError(`${dir} cannot be created (${codeOf(e)})`);
      }
      const stat = lstatSync(dir);
      if (!stat.isDirectory()) throw new StoreError(`${dir} is not a folder`);
      assertPrivate(dir, stat);
      for (const name of readdirSync(dir)) if (name.endsWith(".tmp")) rmSync(join(dir, name), { force: true });
    },

    async keyPair(seal: SealPort): Promise<KeyPair> {
      const path = join(dir, KEYPAIR);
      let raw = readPrivate(path) as { publicKey?: unknown; privateKey?: unknown } | undefined;
      if (raw === undefined) {
        // The hub takes a different key for a reinstall and drops what the owner allowed.
        if (holdsRecords(dir)) throw new StoreError(`${path} is missing while service keys are stored; disconnect those services first`);
        ignoreInSync(den);
        const made = await seal.generateMachineKeyPair();
        raw = { publicKey: made.publicKey, privateKey: Buffer.from(made.privateKeyPkcs8).toString("base64") };
        writeAtomic(dir, KEYPAIR, JSON.stringify(raw));
      }
      if (typeof raw?.publicKey !== "string" || typeof raw.privateKey !== "string") throw new StoreError(`${path} has an unexpected shape`);
      return { publicKey: raw.publicKey, privateKey: new Uint8Array(Buffer.from(raw.privateKey, "base64")) };
    },

    records(report: (message: string) => void): ConnectionRecord[] {
      const out: ConnectionRecord[] = [];
      for (const name of readdirSync(dir)) {
        const id = name.replace(/\.json$/, "");
        if (!name.endsWith(".json") || !ConnectionIdSchema.safeParse(id).success) continue;
        try {
          out.push(parseRecord(readPrivate(join(dir, name)), id));
        } catch (e) {
          report(e instanceof StoreError ? e.message : `the stored connection ${id} cannot be read`);
        }
      }
      return out;
    },

    save(record: ConnectionRecord, report: (message: string) => void): void {
      ignoreInSync(den);
      writeAtomic(dir, fileOf(record.id), JSON.stringify(record), { afterRename: report });
    },

    remove(id: string): void {
      try {
        rmSync(join(dir, fileOf(id)), { force: true });
        rmSync(join(dir, `${fileOf(id)}.tmp`), { force: true });
        syncDir(dir);
      } catch (e) {
        throw new StoreError(`the stored connection ${id} cannot be removed (${codeOf(e)})`);
      }
    },

    used: () => readUsed(dir),

    writeUsed(used: UsedChange[]): void {
      writeAtomic(dir, USED, JSON.stringify(used));
    },

    marks: () => readMarks(dir),

    writeMarks(marks: Marks): void {
      writeAtomic(dir, MARKS, JSON.stringify(marks));
    },
  };
}

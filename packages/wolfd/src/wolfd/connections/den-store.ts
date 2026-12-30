import {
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

export interface ConnectionRecord {
  id: string;
  changeId: string;
  url: string;
  keyHeader: string;
  privateOrigin?: string;
  key: string;
}

export interface UsedChange {
  id: string;
  result?: AckConnectionChangeBody;
}

export interface KeyPair {
  publicKey: string;
  privateKey: Uint8Array;
}

const USED_KEPT = 1000;
const KEYPAIR = "keypair.json";
const USED = "used.json";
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

function writeAtomic(dir: string, name: string, text: string): void {
  const path = join(dir, name);
  const tmp = `${path}.tmp`;
  rmSync(tmp, { force: true });
  try {
    const fd = openSync(tmp, "wx", 0o600);
    try {
      writeFileSync(fd, text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path);
    syncDir(dir);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw new StoreError(`${path} cannot be written (${codeOf(e)})`);
  }
}

/** The den is synced to backup machines; this folder must not be. The first matching pattern wins, so ours goes first. */
function ignoreInSync(den: string): void {
  const path = join(den, ".stignore");
  let text = "";
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    if (codeOf(e) !== "ENOENT") throw new StoreError(`${path} cannot be read (${codeOf(e)})`);
  }
  if (text.split(/\r?\n/)[0] !== IGNORE) writeAtomic(den, ".stignore", `${IGNORE}\n${text}`);
}

function parseRecord(raw: unknown, id: string): ConnectionRecord {
  const r = raw as ConnectionRecord;
  const ok =
    r?.id === id &&
    typeof r.key === "string" &&
    ConnectionChangeIdSchema.safeParse(r.changeId).success &&
    ServiceUrlSchema.safeParse(r.url).success &&
    KeyHeaderSchema.safeParse(r.keyHeader).success &&
    (r.privateOrigin === undefined || typeof r.privateOrigin === "string");
  if (!ok) throw new StoreError(`the stored connection ${id} has an unexpected shape`);
  return r;
}

export function createDenStore(den: string) {
  const dir = join(den, "connections");
  const fileOf = (id: string) => `${ConnectionIdSchema.parse(id)}.json`;
  return {
    open(): void {
      ignoreInSync(den);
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
        if (readdirSync(dir).some((name) => ConnectionIdSchema.safeParse(name.replace(/\.json$/, "")).success))
          throw new StoreError(`${path} is missing while service keys are stored; disconnect those services first`);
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

    save(record: ConnectionRecord): void {
      writeAtomic(dir, fileOf(record.id), JSON.stringify(record));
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

    /** Throws when the file is there but unusable: an empty list would let an old change be replayed. */
    used(): UsedChange[] {
      const raw = readPrivate(join(dir, USED)) ?? [];
      const ok =
        Array.isArray(raw) &&
        raw.every(
          (u: UsedChange) =>
            ConnectionChangeIdSchema.safeParse(u?.id).success && (u.result === undefined || AckConnectionChangeBodySchema.safeParse(u.result).success),
        );
      if (!ok) throw new StoreError(`${join(dir, USED)} has an unexpected shape`);
      return raw as UsedChange[];
    },

    writeUsed(used: UsedChange[]): void {
      writeAtomic(dir, USED, JSON.stringify(used.slice(-USED_KEPT)));
    },
  };
}

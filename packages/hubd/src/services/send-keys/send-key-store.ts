import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { createSecretFilesPort, type SecretFilesPort } from "../../ports/secret-files.js";

export const SEND_KEY_PREFIX = "wpsend_";
const LAST_USED_FLUSH_MS = 5_000;

export interface StoredSendKey {
  id: string;
  hash: string;
  wolf: string;
  label: string;
  createdAt: string;
}

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");
export const sendKeysDir = (dataDir: string): string => join(dataDir, "send-keys");

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isKey = (k: unknown): k is StoredSendKey => isRecord(k) && ["id", "hash", "wolf", "label", "createdAt"].every((f) => typeof k[f] === "string");

export function createSendKeyStore(dataDir: string, now: () => number = Date.now, files: SecretFilesPort = createSecretFilesPort()) {
  const file = join(sendKeysDir(dataDir), "keys.json");
  const usedFile = join(sendKeysDir(dataDir), "last-used.json");
  const read = (path: string): unknown => {
    try {
      return JSON.parse(files.read(path));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw e;
    }
  };
  const load = (): StoredSendKey[] | undefined => {
    try {
      const doc = read(file);
      if (doc === undefined) return [];
      if (isRecord(doc) && Array.isArray(doc.keys) && doc.keys.every(isKey)) return doc.keys;
    } catch {
      // never the error: a parse error quotes the file
    }
    console.error(`hubd: send keys are unavailable: cannot read ${file}`);
    return undefined;
  };
  const loaded = load();
  let cache = loaded ?? [];
  const keys = (): StoredSendKey[] => cache;
  const save = (next: StoredSendKey[]): void => {
    files.ensureDir(sendKeysDir(dataDir), 0o700);
    files.writeAtomic(file, JSON.stringify({ keys: next }) + "\n", { durable: true });
    cache = next;
  };

  const loadUsed = (): [string, string][] => {
    try {
      const doc = read(usedFile);
      if (isRecord(doc)) return Object.entries(doc).filter((e): e is [string, string] => typeof e[1] === "string");
    } catch {
      // only the "last used" column is lost
    }
    return [];
  };
  let used: Map<string, string> | undefined;
  const lastUsed = (): Map<string, string> => (used ??= new Map(loadUsed()));
  let timer: NodeJS.Timeout | undefined;
  const flush = (): void => {
    if (!timer) return;
    clearTimeout(timer);
    timer = undefined;
    try {
      const live = new Set(keys().map((k) => k.id));
      files.writeAtomic(usedFile, JSON.stringify(Object.fromEntries([...lastUsed()].filter(([id]) => live.has(id)))) + "\n");
    } catch {
      console.error("hubd: could not write the send keys' last use");
    }
  };

  return {
    damaged: loaded === undefined,
    create(wolf: string, label: string): { record: StoredSendKey; key: string } {
      const key = SEND_KEY_PREFIX + randomBytes(32).toString("base64url");
      const record = { id: `sk-${randomBytes(8).toString("hex")}`, hash: sha256(key), wolf, label, createdAt: new Date(now()).toISOString() };
      save([...keys(), record]);
      return { record, key };
    },
    verify(key: string): StoredSendKey | undefined {
      if (!key.startsWith(SEND_KEY_PREFIX)) return undefined;
      const hash = sha256(key);
      return keys().find((k) => k.hash === hash);
    },
    has: (id: string): boolean => keys().some((k) => k.id === id),
    list: (): (StoredSendKey & { lastUsedAt: string | null })[] => keys().map((k) => ({ ...k, lastUsedAt: lastUsed().get(k.id) ?? null })),
    removeWhere(pred: (k: StoredSendKey) => boolean): number {
      const next = keys().filter((k) => !pred(k));
      const gone = keys().length - next.length;
      if (gone) save(next);
      return gone;
    },
    touch(id: string): void {
      lastUsed().set(id, new Date(now()).toISOString());
      timer ??= setTimeout(flush, LAST_USED_FLUSH_MS);
      timer.unref();
    },
    flush,
  };
}
export type SendKeyStore = ReturnType<typeof createSendKeyStore>;

/**
 * Send keys (work-wolfpack-ojSjYN3). `<dataDir>/send-keys/keys.json` holds the sha256 of each key, never the key; `last-used.json` holds the
 * last use, written debounced. Only the send route and the owner's management routes read this store: a send key is not a login.
 * The running hub is the only writer (it holds the data dir's writer lock), so the file is read once.
 */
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

export function createSendKeyStore(dataDir: string, now: () => number = Date.now, files: SecretFilesPort = createSecretFilesPort()) {
  const file = join(sendKeysDir(dataDir), "keys.json");
  const usedFile = join(sendKeysDir(dataDir), "last-used.json");
  const read = <T>(path: string, empty: T): T => {
    try {
      return JSON.parse(files.read(path)) as T;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return empty;
      // A parse error's message quotes the file: say which file only. Throwing keeps a damaged store from being read as empty and overwritten.
      throw new Error(`hubd: cannot read ${path}`);
    }
  };
  let cache: StoredSendKey[] | undefined;
  const keys = (): StoredSendKey[] => (cache ??= read<{ keys: StoredSendKey[] }>(file, { keys: [] }).keys);
  const save = (next: StoredSendKey[]): void => {
    files.ensureDir(sendKeysDir(dataDir), 0o700);
    files.writeAtomic(file, JSON.stringify({ keys: next }) + "\n");
    cache = next;
  };

  let used: Map<string, string> | undefined;
  const lastUsed = (): Map<string, string> => (used ??= new Map(Object.entries(read<Record<string, string>>(usedFile, {}))));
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
    create(wolf: string, label: string): { record: StoredSendKey; key: string } {
      const key = SEND_KEY_PREFIX + randomBytes(32).toString("base64url");
      const record = { id: `sk-${randomBytes(8).toString("hex")}`, hash: sha256(key), wolf, label, createdAt: new Date(now()).toISOString() };
      save([...keys(), record]);
      return { record, key };
    },
    /** The live key this bearer value is. */
    verify(key: string): StoredSendKey | undefined {
      if (!key.startsWith(SEND_KEY_PREFIX)) return undefined;
      const hash = sha256(key); // a lookup by hash: timing tells nothing about the key itself
      return keys().find((k) => k.hash === hash);
    },
    has: (id: string): boolean => keys().some((k) => k.id === id),
    list: (): (StoredSendKey & { lastUsedAt: string | null })[] => keys().map((k) => ({ ...k, lastUsedAt: lastUsed().get(k.id) ?? null })),
    /** Switch off every key `pred` matches; returns how many. */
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

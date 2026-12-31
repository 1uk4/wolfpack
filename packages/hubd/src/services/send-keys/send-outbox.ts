/**
 * Waiting send-key messages (work-wolfpack-ojSjYN3): `<dataDir>/send-keys/outbox/<requestId>.json`, one file per message, so a message is
 * on disk before its sender is answered and storing one never rewrites the others. The running hub is the only writer.
 */
import { join } from "node:path";
import { createSecretFilesPort, type SecretFilesPort } from "../../ports/secret-files.js";
import { createSyncFilePort, type SyncFilePort } from "../../ports/sync-files.js";
import { sendKeysDir } from "./send-key-store.js";

export interface WaitingMessage {
  requestId: string;
  keyId: string;
  wolf: string;
  text: string;
  receivedAt: number;
  seq: number;
}

export function createSendOutbox(dataDir: string, files: SecretFilesPort = createSecretFilesPort(), dirs: SyncFilePort = createSyncFilePort()) {
  const dir = join(sendKeysDir(dataDir), "outbox");
  const fileOf = (requestId: string) => join(dir, `${requestId}.json`);
  const all = new Map<string, WaitingMessage>();
  const found: WaitingMessage[] = [];
  let names: string[] = [];
  try {
    names = dirs.list(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; // made by the first message
  }
  for (const name of names) {
    const path = join(dir, name);
    try {
      // A tmp file is a write the hub died in: its sender was never answered.
      if (name.endsWith(".tmp")) files.unlink(path);
      else found.push(JSON.parse(files.read(path)) as WaitingMessage);
    } catch {
      console.error(`hubd: cannot read ${path}`); // never the error: it quotes the text
    }
  }
  for (const m of found.sort((a, b) => a.seq - b.seq)) all.set(m.requestId, m);
  let seq = found.at(-1)?.seq ?? 0;

  return {
    get: (requestId: string): WaitingMessage | undefined => all.get(requestId),
    list: (): WaitingMessage[] => [...all.values()],
    add(m: Omit<WaitingMessage, "seq">): WaitingMessage {
      const stored = { ...m, seq: ++seq };
      files.ensureDir(dir, 0o700);
      files.writeAtomic(fileOf(m.requestId), JSON.stringify(stored));
      all.set(m.requestId, stored);
      return stored;
    },
    remove(requestId: string): void {
      if (!all.delete(requestId)) return;
      try {
        files.unlink(fileOf(requestId));
      } catch {
        console.error(`hubd: could not remove ${fileOf(requestId)}`);
      }
    },
  };
}
export type SendOutbox = ReturnType<typeof createSendOutbox>;

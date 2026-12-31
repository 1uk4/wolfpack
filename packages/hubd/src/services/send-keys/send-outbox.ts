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

function isMessage(v: unknown, name: string): v is WaitingMessage {
  const m = (v ?? {}) as Record<string, unknown>;
  return (
    name === `${String(m.requestId)}.json` &&
    ["keyId", "wolf", "text"].every((f) => typeof m[f] === "string") &&
    ["receivedAt", "seq"].every((f) => Number.isFinite(m[f]))
  );
}

export function createSendOutbox(dataDir: string, tidy = true, files: SecretFilesPort = createSecretFilesPort(), dirs: SyncFilePort = createSyncFilePort()) {
  const dir = join(sendKeysDir(dataDir), "outbox");
  const fileOf = (requestId: string) => join(dir, `${requestId}.json`);
  const all = new Map<string, WaitingMessage>();
  const found: WaitingMessage[] = [];
  let names: string[] = [];
  let damaged = false;
  try {
    names = dirs.list(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
      damaged = true;
      console.error(`hubd: send keys are unavailable: cannot read ${dir}`);
    }
  }
  for (const name of names) {
    const path = join(dir, name);
    try {
      // A tmp file is a write the hub died in: its sender was never answered.
      if (name.endsWith(".tmp")) {
        if (tidy) files.unlink(path);
        continue;
      }
      const m: unknown = JSON.parse(files.read(path));
      if (!isMessage(m, name)) throw new Error("not a message");
      found.push(m);
    } catch {
      console.error(`hubd: skipping ${path}: cannot read it`); // never the error: it quotes the text
    }
  }
  for (const m of found.sort((a, b) => a.seq - b.seq)) all.set(m.requestId, m);
  let seq = found.at(-1)?.seq ?? 0;

  return {
    damaged,
    get: (requestId: string): WaitingMessage | undefined => all.get(requestId),
    list: (): WaitingMessage[] => [...all.values()],
    add(m: Omit<WaitingMessage, "seq">): WaitingMessage {
      const stored = { ...m, seq: ++seq };
      files.ensureDir(dir, 0o700);
      files.writeAtomic(fileOf(m.requestId), JSON.stringify(stored), { durable: true });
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

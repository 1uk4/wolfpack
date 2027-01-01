import { dirname, join } from "node:path";
import { PutGoogleClientBodySchema, type GoogleClientStatus, type PutGoogleClientBody } from "@wolfpack/protocol";
import { createSyncFilePort, type SyncFilePort } from "../../ports/sync-files.js";
import { HubError } from "../../server/errors.js";

export function createGoogleClientStore(dataDir: string, fs: SyncFilePort = createSyncFilePort()) {
  const dir = join(dataDir, "google-client");
  const path = join(dir, "client.json");

  function withSecret(): PutGoogleClientBody | undefined {
    try {
      const text = fs.read(path);
      return text === undefined ? undefined : PutGoogleClientBodySchema.parse(JSON.parse(text));
    } catch (e) {
      console.error(`hubd: ${path} is unreadable (${e instanceof Error ? e.name : "error"})`);
      throw new HubError("engine_error", "the stored Google client is unreadable; save it again or remove it");
    }
  }

  return {
    withSecret,
    status(): GoogleClientStatus {
      const client = withSecret();
      return client ? { set: true, clientId: client.clientId } : { set: false };
    },
    save(client: PutGoogleClientBody): void {
      const made = !fs.exists(dir);
      fs.mkdir(dir, { recursive: true, mode: 0o700 });
      fs.chmod(dir, 0o700);
      if (made) fs.syncDir(dirname(dir));
      fs.writeText(join(dir, ".gitignore"), "*\n");
      try {
        fs.replaceFsync(path, JSON.stringify(client), 0o600);
        fs.syncDir(dir);
      } catch (e) {
        fs.remove(`${path}.tmp`);
        throw e;
      }
    },
    remove(): void {
      if (!fs.exists(dir)) return;
      fs.remove(`${path}.tmp`);
      fs.remove(path);
      fs.syncDir(dir);
    },
  };
}
export type GoogleClientStore = ReturnType<typeof createGoogleClientStore>;

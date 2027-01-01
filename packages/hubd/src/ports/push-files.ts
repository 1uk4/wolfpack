import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface PushFiles {
  read(name: string): Promise<string | undefined>;
  write(name: string, text: string): Promise<void>;
  setAside(name: string): Promise<void>;
}

export function createPushFiles(dir: string): PushFiles {
  return {
    async read(name) {
      try {
        return await readFile(join(dir, name), "utf8");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw e;
      }
    },
    async setAside(name) {
      await rename(join(dir, name), join(dir, `${name}.corrupt-${Date.now()}`));
    },
    async write(name, text) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await chmod(dir, 0o700);
      const file = join(dir, name);
      const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
      try {
        await writeFile(tmp, text, { mode: 0o600, flush: true });
        await rename(tmp, file);
      } catch (e) {
        await unlink(tmp).catch(() => {});
        throw e;
      }
    },
  };
}
